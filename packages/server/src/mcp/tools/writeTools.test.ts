import { randomUUID } from 'node:crypto'

import { and, count, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { idempotencyKey, record, recordLinkChange, recordRevision } from '../../db/schema/index.ts'
import { createRecordService } from '../../services/records.ts'
import type { RecordService, RecordView } from '../../services/records.ts'
import { auditEntriesAbout } from '../../testing/audit.ts'
import { createWorkspaceService } from '../../services/workspaces.ts'
import { createTestApp, createTestAuth, noOAuthConnections, noRateLimits, testApiKeyService, testAuthConfig, uniqueEmail } from '../../testing/auth.ts'
import { connectTestDatabase } from '../../testing/database.ts'
import type { TestDatabase } from '../../testing/database.ts'
import { FIXTURE_RECORD_TYPES } from '../../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../../testing/logger.ts'
import { ensureTestContractingEntity, okValue, recordCaller, TEST_CONTRACTING_ENTITY } from '../../testing/records.ts'
import type { AccountRecordCaller } from '../../testing/records.ts'
import { addMembership, as, createTestWorkspace, signInPerson } from '../../testing/workspaces.ts'
import type { TestWorkspace } from '../../testing/workspaces.ts'
import type { WorkspaceRole } from '../../workspaceRole.ts'
import { lumenGuide } from '../lumenGuideText.ts'
import { MCP_PATH, MCP_REQUEST_TIMEOUT_MS, mcpRoutes } from '../mcpRoutes.ts'
import { UNKNOWN_WORKSPACE_MESSAGE } from '../workspaceArgument.ts'
import { recordArchiveTool } from './recordArchive.ts'
import { recordCreateTool } from './recordCreate.ts'
import { recordUpdateTool } from './recordUpdate.ts'

/**
 * The MCP write tools over HTTP against real Postgres, with the production
 * types (VEL-545): record_create with an idempotency key, record_update and
 * record_archive with the expected revision, link_create and link_delete,
 * the provenance every write needs, and the L2 milestone check.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
  await ensureTestContractingEntity(database.db)
})

afterAll(async () => {
  await database.close()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function records(): RecordService {
  return createRecordService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

let nextId = 1

function toolCall(name: string, args: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } })
}

const rpcResultSchema = z.object({ jsonrpc: z.literal('2.0'), result: z.record(z.string(), z.unknown()) })
const textResultSchema = z.object({ content: z.tuple([z.object({ type: z.literal('text'), text: z.string() })]) }).strict()
const toolErrorSchema = z.object({ content: z.tuple([z.object({ type: z.literal('text'), text: z.string() })]), isError: z.literal(true) })

async function rpc(app: Hono, secret: string, body: string): Promise<Record<string, unknown>> {
  const response = await app.request(MCP_PATH, {
    method: 'POST',
    headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', authorization: `Bearer ${secret}` },
    body,
  })
  expect(response.status).toBe(200)

  return rpcResultSchema.parse(await response.json()).result
}

async function answer(app: Hono, secret: string, tool: string, args: Readonly<Record<string, unknown>>): Promise<unknown> {
  return JSON.parse(textResultSchema.parse(await rpc(app, secret, toolCall(tool, args))).content[0].text)
}

/** The message of a tool error. */
async function refusal(app: Hono, secret: string, tool: string, args: Readonly<Record<string, unknown>>): Promise<string> {
  return toolErrorSchema.parse(await rpc(app, secret, toolCall(tool, args))).content[0].text
}

const linkEndSchema = z.object({ link_id: z.string().optional(), id: z.string().optional(), title: z.string().optional() }).passthrough()

const recordAnswerSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  type: z.string(),
  title: z.string(),
  status: z.string(),
  owner: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  revision: z.number(),
  archived: z.boolean(),
  fields: z.record(z.string(), z.unknown()),
  body: z.string(),
  links: z.array(z.object({ label: z.string(), kind: z.string(), direction: z.enum(['out', 'in']), derived: z.boolean(), records: z.array(linkEndSchema) })),
  links_truncated: z.boolean(),
})

const createAnswerSchema = recordAnswerSchema.extend({ replayed: z.boolean() })

const linkAnswerSchema = z.object({
  link_id: z.string(),
  record_id: z.string(),
  kind: z.string(),
  label: z.string(),
  note: z.string().nullable(),
  target: z.object({ id: z.string(), workspace_id: z.string(), type: z.string(), title: z.string(), status: z.string(), archived: z.boolean() }),
})

async function member(workspace: TestWorkspace, label: string, role: WorkspaceRole): Promise<AccountRecordCaller> {
  const caller = await recordCaller(database.db, label)
  await addMembership(database.db, workspace.id, caller.actor.account.id, role)

  return caller
}

async function keyFor(person: AccountRecordCaller, name: string, role: 'editor' | 'viewer'): Promise<{ readonly id: string; readonly secret: string }> {
  const created = okValue(await testApiKeyService(database.db).createMine(person, { name, role }))

  return { id: created.key.id, secret: created.secret }
}

/**
 * A person who is editor in `home`, with an editor key and a viewer key.
 * `elsewhere` is a workspace they cannot reach. `owner` is a Person in
 * `home`, to own the records: an owner must be in the record's own workspace
 * (ADR-0031). `elsewhereOwner` is a Person in `elsewhere`.
 */
interface WriteWorld {
  readonly app: Hono
  readonly home: TestWorkspace
  readonly elsewhere: TestWorkspace
  readonly person: AccountRecordCaller
  readonly owner: RecordView
  readonly elsewhereOwner: RecordView
  readonly editorKey: { readonly id: string; readonly secret: string }
  readonly viewerKey: { readonly id: string; readonly secret: string }
}

async function world(label: string): Promise<WriteWorld> {
  const home = await createTestWorkspace(database.db, `${label}-home`)
  const elsewhere = await createTestWorkspace(database.db, `${label}-elsewhere`)
  const homeOwner = await member(home, `${label}-home-owner`, 'owner')
  const elsewhereAdmin = await member(elsewhere, `${label}-elsewhere-owner`, 'owner')
  const person = await member(home, `${label}-person`, 'editor')
  const personIn = async (writer: AccountRecordCaller, workspace: TestWorkspace, title: string): Promise<RecordView> =>
    okValue(
      await records().create(writer, workspace.slug, {
        type: 'person',
        title,
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail(`${label}-owner-person`) },
        classification: 'personal_information',
      }),
    )
  const owner = await personIn(homeOwner, home, `Robin Owner ${label}`)
  const elsewhereOwner = await personIn(elsewhereAdmin, elsewhere, `Elsewhere Owner ${label}`)

  return {
    app: createTestApp(database.db, silentLogger),
    home,
    elsewhere,
    person,
    owner,
    elsewhereOwner,
    editorKey: await keyFor(person, 'Laptop agent', 'editor'),
    viewerKey: await keyFor(person, 'Read-only agent', 'viewer'),
  }
}

const SOURCES = ['https://example.com/contracts/acme', 'VEL-545'] as const

/** record_create's arguments for a vendor, with provenance and a fresh key. */
function vendorArgs(w: WriteWorld, title: string, overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    workspace_id: w.home.id,
    type: 'vendor',
    title,
    status: 'active',
    owner_id: w.owner.id,
    body: `# ${title}\n\nWhat we buy from them.`,
    fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01' },
    classification: 'internal',
    change_summary: `Add ${title} as a vendor`,
    sources: [...SOURCES],
    idempotency_key: randomUUID(),
    ...overrides,
  }
}

async function recordsTitled(workspaceId: string, title: string): Promise<number> {
  const [row] = await database.db.select({ n: count() }).from(record).where(and(eq(record.workspaceId, workspaceId), eq(record.title, title)))

  return row?.n ?? 0
}

async function revisionCount(recordId: string): Promise<number> {
  const [row] = await database.db.select({ n: count() }).from(recordRevision).where(eq(recordRevision.recordId, recordId))

  return row?.n ?? 0
}

describe('the write tools describe themselves (VEL-545)', () => {
  it('lists each write tool as not read-only, with change_summary and sources required, and an idempotency_key on record_create', async () => {
    const w = await world('mcpwrite-list')
    const listed = z
      .object({
        tools: z.array(
          z.object({
            name: z.string(),
            description: z.string(),
            inputSchema: z.object({ properties: z.record(z.string(), z.unknown()), required: z.array(z.string()).optional() }),
            annotations: z.object({ readOnlyHint: z.boolean() }),
          }),
        ),
      })
      .parse(await rpc(w.app, w.viewerKey.secret, JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/list', params: {} })))
    // An extension's tools are the instance's own, and have their own tests (extensions/extensions.test.ts).
    const writes = listed.tools.filter((tool) => !tool.annotations.readOnlyHint && !tool.name.startsWith('ext_'))

    expect(writes.map((tool) => tool.name)).toEqual([
      'record_create',
      'record_update',
      'record_archive',
      'link_create',
      'link_delete',
      'external_ref_add',
      'external_ref_remove',
    ])

    for (const tool of writes) {
      expect(tool.inputSchema.required, tool.name).toEqual(expect.arrayContaining(['workspace_id', 'change_summary', 'sources']))
      expect(tool.description, tool.name).toMatch(/invent/u)
    }

    expect(writes.find((tool) => tool.name === 'record_create')?.inputSchema.required).toEqual(expect.arrayContaining(['idempotency_key', 'type', 'title', 'status']))
    expect(writes.find((tool) => tool.name === 'record_update')?.inputSchema.required).toEqual(expect.arrayContaining(['record_id', 'expected_revision']))
  })
})

describe('record_create (VEL-545)', () => {
  it('creates a vendor with its provenance, on the mcp surface, through the key', async () => {
    const w = await world('mcpwrite-create')
    const created = createAnswerSchema.parse(await answer(w.app, w.editorKey.secret, 'record_create', vendorArgs(w, 'Acme Hosting')))

    expect(created).toMatchObject({
      workspace_id: w.home.id,
      type: 'vendor',
      title: 'Acme Hosting',
      status: 'active',
      revision: 1,
      archived: false,
      replayed: false,
      owner: { id: w.owner.id, name: w.owner.title },
      fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01' },
    })

    const [revision] = await database.db.select().from(recordRevision).where(eq(recordRevision.recordId, created.id))
    expect(revision).toMatchObject({
      surface: 'mcp',
      actorKind: 'api_key',
      actorAccountId: w.person.actor.account.id,
      actorCredentialId: w.editorKey.id,
      summary: 'Add Acme Hosting as a vendor',
      sources: [...SOURCES],
    })
    expect((await auditEntriesAbout(database.db, created.id)).map((entry) => [entry.action, entry.surface])).toEqual([['record.created', 'mcp']])
  })

  it('refuses a call without change_summary or sources, naming each one, and makes nothing', async () => {
    const w = await world('mcpwrite-provenance')
    const { change_summary: _summary, sources: _sources, ...bare } = vendorArgs(w, 'Unexplained')

    const both = await refusal(w.app, w.editorKey.secret, 'record_create', bare)
    expect(both).toContain('change_summary: Required: say what this change does')
    expect(both).toContain('sources: Required: cite at least one URL, file path or ticket id')

    const noSources = await refusal(w.app, w.editorKey.secret, 'record_create', { ...bare, change_summary: 'Add a vendor' })
    expect(noSources).toContain('sources: Required')
    expect(noSources).not.toContain('change_summary')

    // Present but empty: the service refuses, under the tool's own argument names.
    expect(await refusal(w.app, w.editorKey.secret, 'record_create', { ...bare, change_summary: 'Add a vendor', sources: [] })).toBe(
      'provenance_required: Every write over MCP needs change_summary, saying what the change does, and sources, at least one real URL, file path or ticket id it is based on. sources: Cite at least one source: a URL, a file path or a ticket id',
    )
    // Spaces only count as left out over MCP, so the agent is told to give one, not to leave it out.
    expect(await refusal(w.app, w.editorKey.secret, 'record_create', { ...bare, change_summary: '   ', sources: ['VEL-545'] })).toMatch(
      /^provenance_required: .* change_summary: Say what this change does$/u,
    )
    expect(await refusal(w.app, w.editorKey.secret, 'record_create', { ...bare, change_summary: 'Add a vendor', sources: ['VEL-545', '  '] })).toMatch(
      /^provenance_required: .* sources\.1: Give this source, or leave it out of the list$/u,
    )

    // The advertised schema bounds the list, so the SDK refuses a long one briefly, before the tool runs.
    const tooMany = await refusal(w.app, w.editorKey.secret, 'record_create', { ...bare, change_summary: 'Add a vendor', sources: Array.from({ length: 21 }, () => ' ') })
    expect(tooMany).toContain('sources: Cite at most 20 sources')
    expect(tooMany.length).toBeLessThan(300)
    const tooLong = await refusal(w.app, w.editorKey.secret, 'record_create', { ...bare, change_summary: 'Add a vendor', sources: ['x'.repeat(2_001)] })
    expect(tooLong).toContain('sources.0: Keep each source to 2000 characters')

    const { idempotency_key: _key, ...unkeyed } = vendorArgs(w, 'Unkeyed')
    expect(await refusal(w.app, w.editorKey.secret, 'record_create', unkeyed)).toContain('idempotency_key')

    expect(await recordsTitled(w.home.id, 'Unexplained')).toBe(0)
    expect(await recordsTitled(w.home.id, 'Unkeyed')).toBe(0)
  })

  it('refuses a viewer key, a workspace out of reach, and what the type refuses', async () => {
    const w = await world('mcpwrite-refuse')

    expect(await refusal(w.app, w.viewerKey.secret, 'record_create', vendorArgs(w, 'Viewer vendor'))).toMatch(/^forbidden: /u)
    expect(await refusal(w.app, w.editorKey.secret, 'record_create', vendorArgs(w, 'Elsewhere', { workspace_id: w.elsewhere.id }))).toBe(UNKNOWN_WORKSPACE_MESSAGE)
    expect(await refusal(w.app, w.editorKey.secret, 'record_create', vendorArgs(w, 'No owner', { owner_id: undefined }))).toMatch(/^owner_required: /u)
    // An owner must be a Person in the record's own workspace (ADR-0031).
    expect(await refusal(w.app, w.editorKey.secret, 'record_create', vendorArgs(w, 'Foreign owner', { owner_id: w.elsewhereOwner.id }))).toMatch(/^invalid_owner: /u)
    expect(await refusal(w.app, w.editorKey.secret, 'record_create', vendorArgs(w, 'Bad status', { status: 'bankrupt' }))).toMatch(/^invalid_status: /u)
    expect(await refusal(w.app, w.editorKey.secret, 'record_create', vendorArgs(w, 'Bad fields', { fields: { contractingEntities: ['no_such_entity'], renewalDate: '2027-07-01' } }))).toMatch(
      /^invalid_fields /u,
    )
    expect(await recordsTitled(w.home.id, 'Viewer vendor')).toBe(0)
    expect(await recordsTitled(w.home.id, 'Foreign owner')).toBe(0)
  })

  it('answers a repeat of the same key with the record it made, writing no revision and no audit entry', async () => {
    const w = await world('mcpwrite-replay')
    const args = vendorArgs(w, 'Northwind Cloud')
    const first = createAnswerSchema.parse(await answer(w.app, w.editorKey.secret, 'record_create', args))
    const again = createAnswerSchema.parse(await answer(w.app, w.editorKey.secret, 'record_create', args))

    expect(again).toEqual({ ...first, replayed: true })
    expect(await recordsTitled(w.home.id, 'Northwind Cloud')).toBe(1)
    expect(await revisionCount(first.id)).toBe(1)
    expect((await auditEntriesAbout(database.db, first.id)).map((entry) => entry.action)).toEqual(['record.created'])

    // The same key with other arguments is refused.
    expect(await refusal(w.app, w.editorKey.secret, 'record_create', { ...args, title: 'Southwind Cloud' })).toMatch(
      /^idempotency_key_reused: .* idempotency_key: This key was used/u,
    )
    expect(await recordsTitled(w.home.id, 'Southwind Cloud')).toBe(0)

    // The person's other key has keys of its own.
    const otherKey = await keyFor(w.person, 'Second agent', 'editor')
    const other = createAnswerSchema.parse(await answer(w.app, otherKey.secret, 'record_create', { ...args, title: 'Eastwind Cloud' }))
    expect(other.replayed).toBe(false)
  })

  it('treats a key older than 24 hours as unused', async () => {
    const w = await world('mcpwrite-expired')
    const args = vendorArgs(w, 'Old Supplier')
    const first = createAnswerSchema.parse(await answer(w.app, w.editorKey.secret, 'record_create', args))
    const key = z.string().parse(args['idempotency_key'])

    // The key's row as if written 25 hours ago. Only the created_at changes; the table allows it.
    await database.db
      .update(idempotencyKey)
      .set({ createdAt: sql`now() - interval '25 hours'` })
      .where(and(eq(idempotencyKey.credentialId, w.editorKey.id), eq(idempotencyKey.key, key)))

    const later = createAnswerSchema.parse(await answer(w.app, w.editorKey.secret, 'record_create', { ...args, title: 'New Supplier' }))

    expect(later.replayed).toBe(false)
    expect(later.id).not.toBe(first.id)
  })
})

describe('record_update and record_archive (VEL-545)', () => {
  it('updates with the expected revision, and refuses a stale one with the record as it is now', async () => {
    const w = await world('mcpwrite-update')
    const vendor = createAnswerSchema.parse(await answer(w.app, w.editorKey.secret, 'record_create', vendorArgs(w, 'Acme Hosting')))

    const updated = recordAnswerSchema.parse(
      await answer(w.app, w.editorKey.secret, 'record_update', {
        workspace_id: w.home.id,
        record_id: vendor.id,
        expected_revision: 1,
        fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2028-07-01' },
        change_summary: 'Record the renewal',
        sources: ['https://example.com/contracts/acme-renewal'],
      }),
    )
    expect(updated).toMatchObject({ id: vendor.id, revision: 2, fields: { renewalDate: '2028-07-01' } })

    const stale = await refusal(w.app, w.editorKey.secret, 'record_update', {
      workspace_id: w.home.id,
      record_id: vendor.id,
      expected_revision: 1,
      title: 'Acme Overwritten',
      change_summary: 'Rename',
      sources: ['VEL-545'],
    })
    expect(stale).toMatch(/^stale: .*nothing was saved.*expected_revision 2\. Current record: /u)
    const current = recordAnswerSchema.parse(JSON.parse(stale.slice(stale.indexOf('Current record: ') + 'Current record: '.length)))
    expect(current).toMatchObject({ id: vendor.id, title: 'Acme Hosting', revision: 2 })
    expect(await revisionCount(vendor.id)).toBe(2)

    expect(
      await refusal(w.app, w.editorKey.secret, 'record_update', { workspace_id: w.home.id, record_id: vendor.id, expected_revision: 2, change_summary: 'Nothing', sources: ['VEL-545'] }),
    ).toBe('invalid_input Name at least one change')
    expect(await refusal(w.app, w.editorKey.secret, 'record_update', { workspace_id: w.home.id, record_id: vendor.id, expected_revision: 2, title: 'x' })).toContain(
      'change_summary: Required',
    )
    // A nested issue names the tool's own argument.
    expect(
      await refusal(w.app, w.editorKey.secret, 'record_update', {
        workspace_id: w.home.id,
        record_id: vendor.id,
        expected_revision: 2,
        review_by: 'next spring',
        change_summary: 'Set a review date',
        sources: ['VEL-545'],
      }),
    ).toMatch(/^invalid_review_by review_by: /u)
    expect(
      await refusal(w.app, w.viewerKey.secret, 'record_update', {
        workspace_id: w.home.id,
        record_id: vendor.id,
        expected_revision: 2,
        title: 'Viewer rename',
        change_summary: 'Rename',
        sources: ['VEL-545'],
      }),
    ).toMatch(/^forbidden: /u)
  })

  it('archives a record, then refuses to change it, and refuses an archive of an old revision as stale', async () => {
    const w = await world('mcpwrite-archive')
    const vendor = createAnswerSchema.parse(await answer(w.app, w.editorKey.secret, 'record_create', vendorArgs(w, 'Gone Supplier')))
    const provenance = { change_summary: 'We no longer buy from them', sources: ['https://example.com/contracts/ended'] }

    const archived = recordAnswerSchema.parse(
      await answer(w.app, w.editorKey.secret, 'record_archive', { workspace_id: w.home.id, record_id: vendor.id, expected_revision: 1, ...provenance }),
    )
    expect(archived).toMatchObject({ id: vendor.id, archived: true, revision: 2 })

    expect(await refusal(w.app, w.editorKey.secret, 'record_archive', { workspace_id: w.home.id, record_id: vendor.id, expected_revision: 1, ...provenance })).toMatch(
      /^stale: /u,
    )
    expect(await refusal(w.app, w.editorKey.secret, 'record_archive', { workspace_id: w.home.id, record_id: vendor.id, expected_revision: 2, ...provenance })).toMatch(
      /^already_archived: /u,
    )
    expect(
      await refusal(w.app, w.editorKey.secret, 'record_update', { workspace_id: w.home.id, record_id: vendor.id, expected_revision: 2, title: 'Back', ...provenance }),
    ).toMatch(/^archived: /u)
    expect(await refusal(w.app, w.editorKey.secret, 'record_archive', { workspace_id: w.home.id, record_id: randomUUID(), expected_revision: 1, ...provenance })).toMatch(
      /^not_found: /u,
    )

    const [revision] = await database.db.select().from(recordRevision).where(and(eq(recordRevision.recordId, vendor.id), eq(recordRevision.revision, 2)))
    expect(revision).toMatchObject({ archived: true, surface: 'mcp', summary: 'We no longer buy from them' })
  })
})

describe('link_create and link_delete (VEL-545)', () => {
  it('refuses a second "For" link from a contract with words that say how to fix it (VEL-608)', async () => {
    const w = await world('mcpwrite-single-link')
    const first = createAnswerSchema.parse(await answer(w.app, w.editorKey.secret, 'record_create', vendorArgs(w, 'First Supplier')))
    const second = createAnswerSchema.parse(await answer(w.app, w.editorKey.secret, 'record_create', vendorArgs(w, 'Second Supplier')))
    const contract = createAnswerSchema.parse(
      await answer(w.app, w.editorKey.secret, 'record_create', {
        workspace_id: w.home.id,
        type: 'contract',
        title: 'Supply agreement',
        status: 'active',
        owner_id: w.owner.id,
        fields: { contractingEntity: TEST_CONTRACTING_ENTITY, renewalDate: '2027-07-01' },
        change_summary: 'Add the supply agreement',
        sources: [...SOURCES],
        idempotency_key: randomUUID(),
      }),
    )
    const provenance = { change_summary: 'The agreement is with this supplier', sources: ['https://example.com/contracts/supply'] }
    const link = (targetId: string) => ({ workspace_id: w.home.id, record_id: contract.id, target_id: targetId, kind: 'for', ...provenance })

    linkAnswerSchema.parse(await answer(w.app, w.editorKey.secret, 'link_create', link(first.id)))
    expect(await refusal(w.app, w.editorKey.secret, 'link_create', link(second.id))).toBe(
      'link_limit_reached: The source record’s type allows one link of that kind to that type, and the record already has one. record_get lists its links; link_delete removes one first.',
    )
  })

  it('links a system to its vendor and removes the link, each with a change row', async () => {
    const w = await world('mcpwrite-links')
    const vendor = createAnswerSchema.parse(await answer(w.app, w.editorKey.secret, 'record_create', vendorArgs(w, 'Acme Hosting')))
    const system = createAnswerSchema.parse(
      await answer(w.app, w.editorKey.secret, 'record_create', {
        workspace_id: w.home.id,
        type: 'system',
        title: 'Rota app',
        status: 'live',
        owner_id: w.owner.id,
        classification: 'internal',
        change_summary: 'Add the rota app',
        sources: ['https://example.com/rota'],
        idempotency_key: randomUUID(),
      }),
    )
    const provenance = { change_summary: 'The rota app runs on Acme', sources: ['https://example.com/rota/hosting'] }

    const link = linkAnswerSchema.parse(
      await answer(w.app, w.editorKey.secret, 'link_create', { workspace_id: w.home.id, record_id: system.id, target_id: vendor.id, kind: 'hosted_on', note: 'production', ...provenance }),
    )
    expect(link).toMatchObject({ record_id: system.id, kind: 'hosted_on', label: 'Hosted on', note: 'production', target: { id: vendor.id, title: 'Acme Hosting' } })

    // record_get on the source shows the link with the id link_delete takes.
    const got = recordAnswerSchema.parse(await answer(w.app, w.editorKey.secret, 'record_get', { workspace_id: w.home.id, record_id: system.id }))
    expect(got.links.find((group) => group.kind === 'hosted_on')?.records[0]).toMatchObject({ link_id: link.link_id, id: vendor.id })

    expect(
      await refusal(w.app, w.editorKey.secret, 'link_create', { workspace_id: w.home.id, record_id: system.id, target_id: vendor.id, kind: 'owns', ...provenance }),
    ).toMatch(/^unknown_link_kind: /u)
    expect(
      await refusal(w.app, w.editorKey.secret, 'link_create', { workspace_id: w.home.id, record_id: system.id, target_id: vendor.id, kind: 'hosted_on', ...provenance }),
    ).toMatch(/^link_exists: /u)
    expect(await refusal(w.app, w.editorKey.secret, 'link_create', { workspace_id: w.home.id, record_id: system.id, target_id: vendor.id, kind: 'depends_on' })).toContain(
      'change_summary: Required',
    )
    expect(
      await refusal(w.app, w.viewerKey.secret, 'link_create', { workspace_id: w.home.id, record_id: system.id, target_id: vendor.id, kind: 'depends_on', ...provenance }),
    ).toMatch(/^forbidden: /u)

    const removal = { change_summary: 'The rota app moved off Acme', sources: ['VEL-545'] }
    expect(await refusal(w.app, w.editorKey.secret, 'link_delete', { workspace_id: w.home.id, record_id: system.id, link_id: randomUUID(), ...removal })).toMatch(
      /^not_found: No link with that link_id/u,
    )
    expect(await answer(w.app, w.editorKey.secret, 'link_delete', { workspace_id: w.home.id, record_id: system.id, link_id: link.link_id, ...removal })).toEqual({
      removed: true,
      link_id: link.link_id,
    })

    const changes = await database.db.select().from(recordLinkChange).where(eq(recordLinkChange.linkId, link.link_id))
    expect(changes.map((row) => [row.action, row.surface, row.actorCredentialId, row.summary, row.sources]).sort()).toEqual(
      [
        ['created', 'mcp', w.editorKey.id, provenance.change_summary, provenance.sources],
        ['deleted', 'mcp', w.editorKey.id, removal.change_summary, removal.sources],
      ].sort(),
    )

    // record_link_history shows both changes on each record, newest first, with who, from where, why and from what (VEL-581).
    const historySchema = z.object({
      changes: z.array(
        z.object({
          action: z.string(),
          kind: z.string(),
          label: z.string(),
          direction: z.string(),
          at: z.iso.datetime(),
          far: z.record(z.string(), z.unknown()),
          actor: z.object({ kind: z.string(), name: z.string().nullable() }).nullable(),
          surface: z.string().nullable(),
          summary: z.string().nullable(),
          sources: z.array(z.string()).nullable(),
        }),
      ),
      next_cursor: z.string().nullable(),
    })
    const onSystem = historySchema.parse(await answer(w.app, w.viewerKey.secret, 'record_link_history', { workspace_id: w.home.id, record_id: system.id }))
    expect(onSystem.next_cursor).toBeNull()
    expect(onSystem.changes.map((change) => [change.action, change.label, change.direction, change.far['id'], change.actor?.kind, change.surface, change.summary, change.sources])).toEqual([
      ['deleted', 'Hosted on', 'out', vendor.id, 'api_key', 'mcp', removal.change_summary, removal.sources],
      ['created', 'Hosted on', 'out', vendor.id, 'api_key', 'mcp', provenance.change_summary, provenance.sources],
    ])
    const onVendor = historySchema.parse(await answer(w.app, w.viewerKey.secret, 'record_link_history', { workspace_id: w.home.id, record_id: vendor.id, limit: 1 }))
    expect(onVendor.changes.map((change) => [change.action, change.direction, change.far['id']])).toEqual([['deleted', 'in', system.id]])
    expect(onVendor.next_cursor).not.toBeNull()
    expect(await refusal(w.app, w.viewerKey.secret, 'record_link_history', { workspace_id: w.home.id, record_id: randomUUID() })).toMatch(/^not_found: /u)
  })
})

describe('the L2 milestone (VEL-545)', () => {
  it('an editor’s API key adds a vendor with sources over /mcp, and a signed-in person sees the key’s person, the key, the summary and the sources in its history', async () => {
    const w = await world('mcpwrite-l2')
    const created = createAnswerSchema.parse(
      await answer(w.app, w.editorKey.secret, 'record_create', {
        ...vendorArgs(w, 'Contoso Payroll'),
        change_summary: 'Add Contoso as our payroll vendor',
        sources: ['https://example.com/contracts/contoso', 'VEL-545'],
      }),
    )

    const reader = await signInPerson(database.db, w.app, 'mcpwrite-l2-reader')
    await addMembership(database.db, w.home.id, reader.accountId, 'viewer')
    const response = await w.app.request(`/v1/workspaces/${w.home.slug}/records/${created.id}/revisions`, as(reader))
    expect(response.status).toBe(200)

    const history = z
      .object({
        revisions: z.array(
          z.object({
            revision: z.number(),
            actor: z.object({ kind: z.string(), name: z.string().nullable(), credential: z.object({ name: z.string().nullable(), deleted: z.boolean() }).nullable() }),
            surface: z.string(),
            summary: z.string().nullable(),
            sources: z.array(z.string()),
          }),
        ),
      })
      .parse(await response.json())

    expect(history.revisions).toEqual([
      {
        revision: 1,
        actor: { kind: 'api_key', name: w.person.actor.account.name, credential: { name: 'Laptop agent', deleted: false } },
        surface: 'mcp',
        summary: 'Add Contoso as our payroll vendor',
        sources: ['https://example.com/contracts/contoso', 'VEL-545'],
      },
    ])
  })
})

describe('history after a key is gone (VEL-545)', () => {
  it('says the key was deleted when its row no longer exists', async () => {
    const w = await world('mcpwrite-deleted-key')
    const doomed = await keyFor(w.person, 'Short-lived agent', 'editor')
    const created = createAnswerSchema.parse(await answer(w.app, doomed.secret, 'record_create', vendorArgs(w, 'Fabrikam')))
    okValue(await records().update(w.person, w.home.slug, created.id, { expectedRevision: 1, changes: { body: '# Fabrikam\n\nChanged in the UI.' } }))

    // Revoking keeps the row; only removing the person's account removes it. Here the row goes directly.
    await database.db.execute(sql`delete from api_key where id = ${doomed.id}`)

    const page = okValue(await records().listRevisions(w.person, w.home.slug, created.id, {}))
    expect(page.revisions.map((revision) => [revision.revision, revision.actor.credential])).toEqual([
      [2, null],
      [1, { kind: 'api_key', name: null, deleted: true }],
    ])
    expect(await database.db.select().from(idempotencyKey).where(eq(idempotencyKey.credentialId, doomed.id))).toEqual([])
  })
})

describe('a write whose links cannot be read afterwards (VEL-545)', () => {
  it('answers ok with the record as written, links null and links_unavailable true, not a refusal', async () => {
    const w = await world('mcpwrite-links-gone')
    const vendor = createAnswerSchema.parse(await answer(w.app, w.editorKey.secret, 'record_create', vendorArgs(w, 'Acme Hosting')))
    // The link read refuses, as it would for a role lost between the write and the read.
    const noLinkRead = { listForRecord: () => Promise.resolve({ kind: 'refused', refusal: 'not_found', issues: [] } as const) }
    const workspaces = createWorkspaceService({
      db: database.db,
      changes: createTestAuth(database.db, silentLogger).workspaces,
      logger: silentLogger,
      allowedDomains: testAuthConfig.allowedDomains,
      now: () => new Date(),
    })
    const app = new Hono()
    app.route(
      '/',
      mcpRoutes({
        logger: silentLogger,
        apiKeys: testApiKeyService(database.db),
        oauthConnections: noOAuthConnections,
        workspaces,
        tools: [recordCreateTool(FIXTURE_RECORD_TYPES, records(), noLinkRead), recordUpdateTool(records(), noLinkRead), recordArchiveTool(records(), noLinkRead)],
        guide: lumenGuide([]),
        publicOrigin: testAuthConfig.url,
        requestTimeoutMs: MCP_REQUEST_TIMEOUT_MS,
        rateLimits: noRateLimits,
      }),
    )
    const provenance = { change_summary: 'Record the renewal', sources: ['VEL-545'] }
    const withoutLinks = { links: null, links_truncated: null, links_unavailable: true }

    const updated = await answer(app, w.editorKey.secret, 'record_update', { workspace_id: w.home.id, record_id: vendor.id, expected_revision: 1, title: 'Acme Cloud', ...provenance })
    expect(updated).toMatchObject({ id: vendor.id, title: 'Acme Cloud', revision: 2, ...withoutLinks })

    const created = await answer(app, w.editorKey.secret, 'record_create', vendorArgs(w, 'Beta Hosting'))
    expect(created).toMatchObject({ title: 'Beta Hosting', revision: 1, replayed: false, ...withoutLinks })

    const archived = await answer(app, w.editorKey.secret, 'record_archive', { workspace_id: w.home.id, record_id: vendor.id, expected_revision: 2, ...provenance })
    expect(archived).toMatchObject({ id: vendor.id, archived: true, revision: 3, ...withoutLinks })

    // A stale write saved nothing, so it reads like record_get: still stale, with the revision, and none of the record's content.
    const stale = await refusal(app, w.editorKey.secret, 'record_update', { workspace_id: w.home.id, record_id: vendor.id, expected_revision: 1, title: 'Late', ...provenance })
    expect(stale).toBe(
      'stale: The record has changed since the revision you based this on, so nothing was saved. It is at revision 3 now. This credential cannot read it now.',
    )
    expect(stale).not.toContain('Acme Cloud')
    const staleArchive = await refusal(app, w.editorKey.secret, 'record_archive', { workspace_id: w.home.id, record_id: vendor.id, expected_revision: 1, ...provenance })
    expect(staleArchive).toMatch(/^stale: .*revision 3 now\. This credential cannot read it now\.$/u)
  })
})
