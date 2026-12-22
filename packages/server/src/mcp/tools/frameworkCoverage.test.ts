import { randomUUID } from 'node:crypto'

import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { createLinkService } from '../../services/links.ts'
import { createRecordService } from '../../services/records.ts'
import type { CreateRecordInput, RecordView } from '../../services/records.ts'
import { createTestApp, testApiKeyService, uniqueEmail } from '../../testing/auth.ts'
import { connectTestDatabase } from '../../testing/database.ts'
import type { TestDatabase } from '../../testing/database.ts'
import { FIXTURE_RECORD_TYPES } from '../../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../../testing/logger.ts'
import { ensureTestContractingEntity, okValue, recordCaller, TEST_CONTRACTING_ENTITY } from '../../testing/records.ts'
import type { AccountRecordCaller } from '../../testing/records.ts'
import { addMembership, createTestWorkspace } from '../../testing/workspaces.ts'
import type { TestWorkspace } from '../../testing/workspaces.ts'
import type { WorkspaceRole } from '../../workspaceRole.ts'
import { MCP_PATH } from '../mcpRoutes.ts'
import { UNKNOWN_WORKSPACE_MESSAGE } from '../workspaceArgument.ts'

/**
 * The `framework_coverage` tool over HTTP against real Postgres (VEL-567):
 * an editor key and a viewer key, a credential that cannot reach a control's
 * workspace, and the refusals.
 */

let database: TestDatabase
let app: Hono

beforeAll(async () => {
  database = await connectTestDatabase()
  await ensureTestContractingEntity(database.db)
  app = createTestApp(database.db, silentLogger)
})

afterAll(async () => {
  await database.close()
})

const records = () => createRecordService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
const links = () => createLinkService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })

let nextId = 1

function toolCall(args: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name: 'framework_coverage', arguments: args } })
}

const rpcResultSchema = z.object({ jsonrpc: z.literal('2.0'), result: z.record(z.string(), z.unknown()) })
const textResultSchema = z.object({ content: z.tuple([z.object({ type: z.literal('text'), text: z.string() })]) }).strict()
const toolErrorSchema = z.object({ content: z.tuple([z.object({ type: z.literal('text'), text: z.string() })]), isError: z.literal(true) })

async function rpc(secret: string, args: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> {
  const response = await app.request(MCP_PATH, {
    method: 'POST',
    headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', authorization: `Bearer ${secret}` },
    body: toolCall(args),
  })
  expect(response.status).toBe(200)

  return rpcResultSchema.parse(await response.json()).result
}

const answerSchema = z
  .object({
    framework: z.object({ id: z.string(), title: z.string(), status: z.string() }).strict(),
    contracting_entity: z.string(),
    as_at: z.string(),
    ready: z.boolean(),
    blocking: z.number(),
    counts: z.record(z.string(), z.number()),
    restricted_obligations: z.number(),
    groups: z.array(
      z
        .object({
          group: z.string().nullable(),
          obligations: z.array(
            z
              .object({
                id: z.string(),
                workspace: z.string().nullable(),
                reference: z.string().nullable(),
                title: z.string(),
                state: z.string(),
                needs_work: z.boolean(),
                restricted_controls: z.number(),
                reason: z.string().nullable(),
                controls: z.array(z.object({ id: z.string(), workspace: z.string().nullable(), title: z.string(), status: z.string() }).loose()),
              })
              .strict(),
          ),
        })
        .strict(),
    ),
  })
  .strict()

async function answer(secret: string, args: Readonly<Record<string, unknown>>) {
  return answerSchema.parse(JSON.parse(textResultSchema.parse(await rpc(secret, args)).content[0].text))
}

async function refusal(secret: string, args: Readonly<Record<string, unknown>>): Promise<string> {
  return toolErrorSchema.parse(await rpc(secret, args)).content[0].text
}

async function member(workspace: TestWorkspace, label: string, role: WorkspaceRole): Promise<AccountRecordCaller> {
  const caller = await recordCaller(database.db, label)
  await addMembership(database.db, workspace.id, caller.actor.account.id, role)

  return caller
}

async function keyFor(person: AccountRecordCaller, role: 'editor' | 'viewer'): Promise<string> {
  const created = await testApiKeyService(database.db).createMine(person, { name: `${role} key`, role })

  if (created.kind === 'refused') {
    throw new Error(`Could not create the key: ${created.refusal}`)
  }

  return created.value.secret
}

interface World {
  readonly compliance: TestWorkspace
  readonly hidden: TestWorkspace
  readonly editorKey: string
  readonly viewerKey: string
  /** A key for a person who reaches the hidden workspace too. */
  readonly bothKey: string
  readonly frameworkId: string
  readonly obligationId: string
  readonly controlId: string
}

async function world(label: string): Promise<World> {
  const compliance = await createTestWorkspace(database.db, `${label}-compliance`)
  const hidden = await createTestWorkspace(database.db, `${label}-hidden`)
  const editor = await member(compliance, `${label}-editor`, 'owner')
  const viewer = await member(compliance, `${label}-viewer`, 'viewer')
  const both = await member(hidden, `${label}-both`, 'owner')
  await addMembership(database.db, compliance.id, both.actor.account.id, 'viewer')

  // An owner must be a Person in the record's own workspace (ADR-0031), so each workspace has one.
  const personIn = async (writer: AccountRecordCaller, workspace: TestWorkspace): Promise<RecordView> =>
    okValue(
      await records().create(writer, workspace.slug, {
        type: 'person',
        title: 'Kim Controls',
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail(`${label}-person`) },
        classification: 'personal_information',
      }),
    )
  const complianceOwner = await personIn(editor, compliance)
  const hiddenOwner = await personIn(both, hidden)
  const appliesTo = [TEST_CONTRACTING_ENTITY]
  const input = (owner: RecordView, type: string, title: string, status: string, fields: Readonly<Record<string, unknown>>): CreateRecordInput => ({
    type,
    title,
    slug: `${type}-${randomUUID()}`,
    status,
    ownerId: owner.id,
    body: '',
    fields,
  })
  const create = async (caller: AccountRecordCaller, workspace: TestWorkspace, record: CreateRecordInput): Promise<RecordView> => okValue(await records().create(caller, workspace.slug, record))

  const framework = await create(editor, compliance, input(complianceOwner, 'framework', 'A standard', 'in_scope', { kind: 'standard', appliesTo }))
  const obligation = await create(editor, compliance, input(complianceOwner, 'obligation', 'Keep an asset list', 'applies', { reference: 'A.5.9', group: 'Annex A.5', appliesTo }))
  const control = await create(both, hidden, input(hiddenOwner, 'control', 'Asset register', 'in_place', { appliesTo }))

  okValue(await links().create(editor, compliance.slug, obligation.id, { targetId: framework.id, kind: 'part_of' }))
  okValue(await links().create(both, hidden.slug, control.id, { targetId: obligation.id, kind: 'addresses' }))

  return {
    compliance,
    hidden,
    editorKey: await keyFor(editor, 'editor'),
    viewerKey: await keyFor(viewer, 'viewer'),
    bothKey: await keyFor(both, 'viewer'),
    frameworkId: framework.id,
    obligationId: obligation.id,
    controlId: control.id,
  }
}

describe('framework_coverage', () => {
  it('answers an editor key with "cannot_confirm" for a control in a workspace it cannot reach, naming nothing in it', async () => {
    const w = await world('cov-tool-editor')
    const text = textResultSchema.parse(await rpc(w.editorKey, { workspace_id: w.compliance.id, record_id: w.frameworkId, contracting_entity: TEST_CONTRACTING_ENTITY })).content[0].text
    const found = answerSchema.parse(JSON.parse(text))

    expect(found).toMatchObject({ framework: { id: w.frameworkId }, contracting_entity: TEST_CONTRACTING_ENTITY, ready: false, blocking: 1, counts: { cannot_confirm: 1 } })
    expect(found.groups).toEqual([
      {
        group: 'Annex A.5',
        obligations: [
          { id: w.obligationId, workspace: w.compliance.slug, reference: 'A.5.9', title: 'Keep an asset list', state: 'cannot_confirm', needs_work: false, restricted_controls: 1, reason: null, controls: [] },
        ],
      },
    ])
    expect(text).not.toContain(w.controlId)
    expect(text).not.toContain(w.hidden.slug)
  })

  it('answers a viewer key the same way', async () => {
    const w = await world('cov-tool-viewer')
    const found = await answer(w.viewerKey, { workspace_id: w.compliance.id, record_id: w.frameworkId, contracting_entity: TEST_CONTRACTING_ENTITY })

    expect(found.groups[0]?.obligations[0]?.state).toBe('cannot_confirm')
  })

  it('shows the control to a key that reaches its workspace, on the as-at date', async () => {
    const w = await world('cov-tool-both')
    const found = await answer(w.bothKey, { workspace_id: w.compliance.id, record_id: w.frameworkId, contracting_entity: TEST_CONTRACTING_ENTITY, as_at: '2026-01-01' })

    expect(found.as_at).toBe('2026-01-01')
    expect(found.groups[0]?.obligations[0]).toMatchObject({ state: 'no_evidence', restricted_controls: 0, controls: [{ id: w.controlId, workspace: w.hidden.slug, title: 'Asset register', status: 'in_place' }] })
  })

  it('refuses a record that is not a framework, an unknown entity, a bad date and a workspace the key cannot reach', async () => {
    const w = await world('cov-tool-refuse')

    expect(await refusal(w.editorKey, { workspace_id: w.compliance.id, record_id: w.obligationId })).toMatch(/^not_found: /u)
    expect(await refusal(w.editorKey, { workspace_id: w.compliance.id, record_id: w.frameworkId, contracting_entity: 'no_such_entity' })).toMatch(/^unknown_contracting_entity: /u)
    expect(await refusal(w.editorKey, { workspace_id: w.compliance.id, record_id: w.frameworkId, as_at: '2026-02-30' })).toMatch(/^invalid_input: .*as_at: /u)
    expect(await refusal(w.editorKey, { workspace_id: w.hidden.id, record_id: w.frameworkId })).toBe(UNKNOWN_WORKSPACE_MESSAGE)
  })
})
