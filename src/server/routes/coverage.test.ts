import { randomUUID } from 'node:crypto'

import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { createLinkService } from '../services/links.ts'
import { createRecordService } from '../services/records.ts'
import type { CreateRecordInput, RecordView } from '../services/records.ts'
import { createTestApp, testApiKeyService, testAuthConfig, uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../testing/logger.ts'
import { ensureTestContractingEntity, okValue, recordCaller, TEST_CONTRACTING_ENTITY } from '../testing/records.ts'
import type { AccountRecordCaller } from '../testing/records.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'
import type { TestWorkspace } from '../testing/workspaces.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'

/**
 * The coverage route over HTTP against real Postgres (VEL-567): a person's
 * key as editor and as viewer, a caller who cannot reach a control's
 * workspace, the query parameters and the refusals.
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

const coverageSchema = z
  .object({
    framework: z.object({ id: z.string(), title: z.string(), status: z.string(), workspaceId: z.string() }).strict(),
    contractingEntity: z.object({ key: z.string(), name: z.string() }).strict(),
    contractingEntities: z.array(z.object({ key: z.string(), name: z.string() }).strict()),
    workspaces: z.array(z.object({ id: z.string(), slug: z.string(), name: z.string() }).strict()),
    coverage: z
      .object({
        asAt: z.string(),
        verdict: z.object({ ready: z.boolean(), blocking: z.number() }).strict(),
        counts: z.record(z.string(), z.number()),
        restrictedObligations: z.number(),
        groups: z.array(
          z
            .object({
              name: z.string().nullable(),
              obligations: z.array(
                z.object({ id: z.string(), reference: z.string().nullable(), title: z.string(), state: z.string(), needsWork: z.boolean(), restrictedControls: z.number(), controls: z.array(z.object({ id: z.string(), title: z.string() }).loose()) }).loose(),
              ),
            })
            .strict(),
        ),
      })
      .strict(),
  })
  .strict()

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
}

async function world(label: string): Promise<World> {
  const compliance = await createTestWorkspace(database.db, `${label}-compliance`)
  const hidden = await createTestWorkspace(database.db, `${label}-hidden`)
  const editor = await member(compliance, `${label}-editor`, 'owner')
  const viewer = await member(compliance, `${label}-viewer`, 'viewer')
  const both = await member(hidden, `${label}-both`, 'owner')
  await addMembership(database.db, compliance.id, both.actor.account.id, 'viewer')

  // Each workspace's records need a Person of their own, written by its owner (ADR-0031).
  const person = okValue(
    await records().create(editor, compliance.slug, {
      type: 'person',
      title: 'Kim Controls',
      slug: `person-${randomUUID()}`,
      status: 'active',
      body: '',
      fields: { email: uniqueEmail(`${label}-person`) },
      classification: 'personal_information',
    }),
  )
  const hiddenPerson = okValue(
    await records().create(both, hidden.slug, {
      type: 'person',
      title: 'Hidden Controls',
      slug: `person-${randomUUID()}`,
      status: 'active',
      body: '',
      fields: { email: uniqueEmail(`${label}-hidden-person`) },
      classification: 'personal_information',
    }),
  )
  const appliesTo = [TEST_CONTRACTING_ENTITY]
  const input = (type: string, title: string, status: string, fields: Readonly<Record<string, unknown>>): CreateRecordInput => ({
    type,
    title,
    slug: `${type}-${randomUUID()}`,
    status,
    ownerId: person.id,
    body: '',
    fields,
  })
  const create = async (caller: AccountRecordCaller, workspace: TestWorkspace, record: CreateRecordInput): Promise<RecordView> => okValue(await records().create(caller, workspace.slug, record))

  const framework = await create(editor, compliance, input('framework', 'A standard', 'in_scope', { kind: 'standard', appliesTo }))
  const obligation = await create(editor, compliance, input('obligation', 'Keep an asset list', 'applies', { reference: 'A.5.9', appliesTo }))
  const control = await create(both, hidden, { ...input('control', 'Asset register', 'in_place', { appliesTo }), ownerId: hiddenPerson.id })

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
  }
}

function coveragePath(slug: string, id: string, query = ''): string {
  return `/v1/workspaces/${slug}/records/${id}/coverage${query}`
}

async function get(path: string, secret: string): Promise<Response> {
  return app.request(path, { headers: { authorization: `Bearer ${secret}` } })
}

const ENTITY_QUERY = `?contractingEntity=${TEST_CONTRACTING_ENTITY}`

describe('GET a framework’s coverage', () => {
  it('shows a caller who cannot reach the control’s workspace "Cannot confirm", with an editor key', async () => {
    const w = await world('cov-route-editor')
    const response = await get(coveragePath(w.compliance.slug, w.frameworkId, ENTITY_QUERY), w.editorKey)

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')

    const body = coverageSchema.parse(await response.json())
    const [row] = body.coverage.groups.flatMap((group) => group.obligations)

    expect(row).toMatchObject({ id: w.obligationId, state: 'cannot_confirm', restrictedControls: 1, controls: [] })
    expect(body.coverage.verdict).toEqual({ ready: false, blocking: 1 })
    // The restricted control's id appears nowhere.
    expect(JSON.stringify(body)).not.toContain(w.hidden.slug)
  })

  it('answers a viewer key the same way', async () => {
    const w = await world('cov-route-viewer')
    const body = coverageSchema.parse(await (await get(coveragePath(w.compliance.slug, w.frameworkId, ENTITY_QUERY), w.viewerKey)).json())

    expect(body.coverage.groups[0]?.obligations[0]?.state).toBe('cannot_confirm')
  })

  it('shows the control to a caller who reaches its workspace, and judges on the as-at date', async () => {
    const w = await world('cov-route-both')
    const body = coverageSchema.parse(await (await get(coveragePath(w.compliance.slug, w.frameworkId, `${ENTITY_QUERY}&asAt=2026-01-01`), w.bothKey)).json())

    expect(body.coverage.asAt).toBe('2026-01-01')
    expect(body.coverage.groups[0]?.obligations[0]).toMatchObject({ state: 'no_evidence', restrictedControls: 0, controls: [{ title: 'Asset register' }] })
  })

  it('refuses a bad query, a repeated parameter, an unknown entity and a bad date', async () => {
    const w = await world('cov-route-refuse')
    const path = (query: string) => coveragePath(w.compliance.slug, w.frameworkId, query)

    expect((await get(path('?colour=red'), w.editorKey)).status).toBe(400)
    expect((await get(path(`${ENTITY_QUERY}&contractingEntity=${TEST_CONTRACTING_ENTITY}`), w.editorKey)).status).toBe(400)

    const unknown = await get(path('?contractingEntity=no_such_entity'), w.editorKey)
    expect(unknown.status).toBe(422)
    expect(await unknown.json()).toMatchObject({ error: 'unknown_contracting_entity' })

    // A NUL would reach Postgres and fail there, so the service refuses the key's shape first.
    const nul = await get(path('?contractingEntity=a%00b'), w.editorKey)
    expect(nul.status).toBe(400)
    expect(await nul.json()).toMatchObject({ error: 'invalid_input' })

    const badDate = await get(path(`${ENTITY_QUERY}&asAt=tomorrow`), w.editorKey)
    expect(badDate.status).toBe(400)
    expect(await badDate.json()).toMatchObject({ error: 'invalid_input' })
  })

  it('answers 404 for a record that is not a framework, and for a workspace the caller cannot reach', async () => {
    const w = await world('cov-route-missing')

    expect((await get(coveragePath(w.compliance.slug, w.obligationId, ENTITY_QUERY), w.editorKey)).status).toBe(404)
    expect((await get(coveragePath(w.hidden.slug, w.frameworkId, ENTITY_QUERY), w.editorKey)).status).toBe(404)
  })

  it('needs a caller', async () => {
    const w = await world('cov-route-anonymous')

    expect((await app.request(coveragePath(w.compliance.slug, w.frameworkId, ENTITY_QUERY), { headers: { origin: testAuthConfig.url } })).status).toBe(401)
  })
})
