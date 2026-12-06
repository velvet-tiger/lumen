import { randomUUID } from 'node:crypto'

import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { KELPIE_PROVIDER_DECLARATION, KELPIE_PROVIDER_NAME } from '../../externalRefs/kelpieProvider.ts'
import { createKelpieClient } from '../../kelpie/kelpieClient.ts'
import { createRecordTypeRegistry } from '../../records/recordTypes.ts'
import { createRecordService } from '../../services/records.ts'
import { createTestApp, testApiKeyService, testAuthConfig } from '../../testing/auth.ts'
import { connectTestDatabase } from '../../testing/database.ts'
import type { TestDatabase } from '../../testing/database.ts'
import { fakeKelpie } from '../../testing/kelpie.ts'
import type { FakeKelpieOptions } from '../../testing/kelpie.ts'
import { silentLogger } from '../../testing/logger.ts'
import { okValue, recordCaller, TEST_NOTE_TYPE, TEST_PERSON_TYPE } from '../../testing/records.ts'
import type { AccountRecordCaller } from '../../testing/records.ts'
import { addMembership, as, createTestWorkspace, ensureDirectoryWorkspace, signInPerson } from '../../testing/workspaces.ts'
import type { TestWorkspace } from '../../testing/workspaces.ts'
import { LUMEN_GUIDE_URI } from '../lumenGuideText.ts'
import { MCP_PATH } from '../mcpRoutes.ts'

/**
 * The external reference tools over MCP, against real Postgres and a fake
 * Kelpie (VEL-564). Covers adding and removing a reference, the references
 * record_get shows, the refusals an agent can act on, and the Lumen guide as
 * a tool and as a resource.
 *
 * Core tests run with the fixture instance (ADR-0020), so the Vendor type
 * they would otherwise reach does not declare Kelpie. The test type below
 * declares the same Kelpie company kind with a limit of one, as a Vendor does
 * in the instance. The instance's own declaration is checked in
 * `src/instance/server/recordTypes.test.ts`.
 */

const REFERENCE_TYPES = createRecordTypeRegistry(
  [TEST_PERSON_TYPE, { ...TEST_NOTE_TYPE, externalRefs: [{ provider: KELPIE_PROVIDER_NAME, objectType: 'company', label: 'Kelpie company', limit: 1 }] }],
  [KELPIE_PROVIDER_DECLARATION],
)

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const KEY = 'kp_live_mcp_reference_key_1357'
const ADDRESS = 'https://au.kelpiecrm.com'
const COMPANY = 'com_01J8ZQ3R9V6X'
const OTHER_COMPANY = 'com_02K9AR4S0W7Y'
const SOURCES = ['https://example.com/contracts/acme', 'VEL-564'] as const
const KELPIE_RECORDS = {
  [`companies/${COMPANY}`]: { id: COMPANY, name: 'Acme Hosting', summary: 'Our hosting provider' },
  [`companies/${OTHER_COMPANY}`]: { id: OTHER_COMPANY, name: 'Other Hosting', summary: 'Another hosting provider' },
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

/** The JSON of a tool's successful answer. */
async function answer(app: Hono, secret: string, tool: string, args: Readonly<Record<string, unknown>>): Promise<unknown> {
  return JSON.parse(textResultSchema.parse(await rpc(app, secret, toolCall(tool, args))).content[0].text)
}

/** The message of a tool error. */
async function refusal(app: Hono, secret: string, tool: string, args: Readonly<Record<string, unknown>>): Promise<string> {
  return toolErrorSchema.parse(await rpc(app, secret, toolCall(tool, args))).content[0].text
}

const refAnswerSchema = z.object({ id: z.string(), provider: z.string(), object_type: z.string(), display_name: z.string(), gone: z.boolean() }).passthrough()
const addAnswerSchema = z.object({ record_id: z.string(), revision: z.number(), ref: refAnswerSchema })
const recordAnswerSchema = z.object({ id: z.string() }).passthrough()
const recordGetSchema = z
  .object({
    external_refs: z.array(refAnswerSchema),
    external_ref_kinds: z.array(z.object({ provider: z.string(), object_type: z.string(), label: z.string(), limit: z.number().nullable() }).strict()),
  })
  .passthrough()

function records(): ReturnType<typeof createRecordService> {
  return createRecordService({ db: database.db, registry: REFERENCE_TYPES, logger: silentLogger, now: () => new Date() })
}

async function member(workspace: TestWorkspace, label: string, role: 'owner' | 'editor' | 'viewer'): Promise<AccountRecordCaller> {
  const caller = await recordCaller(database.db, label)
  await addMembership(database.db, workspace.id, caller.actor.account.id, role)

  return caller
}

interface ReferenceWorld {
  readonly app: Hono
  readonly home: TestWorkspace
  readonly editorSecret: string
  readonly viewerSecret: string
  readonly directoryOwnerId: string
}

/**
 * A workspace with a connected Kelpie that answers as `options`, an editor key
 * and a viewer key. Records in it need an owner: a Person in the person
 * directory.
 */
async function world(label: string, options: FakeKelpieOptions = { records: KELPIE_RECORDS }): Promise<ReferenceWorld> {
  const client = createKelpieClient({ fetch: fakeKelpie(options).fetch, timeoutMs: 1_000 })
  const app = createTestApp(database.db, silentLogger, testAuthConfig, REFERENCE_TYPES, undefined, undefined, undefined, client)
  const home = await createTestWorkspace(database.db, `${label}-home`)
  // A workspace with members must keep an owner, so the owner joins before the editor and viewer.
  const kelpieOwner = await signInPerson(database.db, app, `${label}-kelpie-owner`)
  await addMembership(database.db, home.id, kelpieOwner.accountId, 'owner')
  const editor = await member(home, `${label}-editor`, 'editor')
  const viewer = await member(home, `${label}-viewer`, 'viewer')

  const connected = await app.request(`/v1/workspaces/${home.slug}/kelpie`, as(kelpieOwner, { method: 'PUT', body: { baseUrl: ADDRESS, apiKey: KEY } }))
  expect(connected.status).toBe(200)

  const directory = await ensureDirectoryWorkspace(database.db)
  const directoryOwner = await member(directory, `${label}-directory-owner`, 'owner')
  const owner = okValue(
    await records().create(directoryOwner, directory.slug, {
      type: 'person',
      title: `Robin Owner ${label}`,
      slug: `person-${randomUUID()}`,
      status: 'current',
      body: '',
      fields: { role: 'Engineer' },
    }),
  )

  return {
    app,
    home,
    editorSecret: okValue(await testApiKeyService(database.db).createMine(editor, { name: 'Editor agent', role: 'editor' })).secret,
    viewerSecret: okValue(await testApiKeyService(database.db).createMine(viewer, { name: 'Viewer agent', role: 'viewer' })).secret,
    directoryOwnerId: owner.id,
  }
}

/** A note made the way an agent makes one, with record_create. A new record is at revision 1. */
async function createNote(w: ReferenceWorld, title: string): Promise<string> {
  const created = recordAnswerSchema.parse(
    await answer(w.app, w.editorSecret, 'record_create', {
      workspace_id: w.home.id,
      type: 'test_note',
      title,
      status: 'published',
      owner_id: w.directoryOwnerId,
      body: `# ${title}\n\nA note the reference is attached to.`,
      fields: { topic: 'hosting' },
      classification: 'internal',
      change_summary: `Add ${title}`,
      sources: [...SOURCES],
      idempotency_key: randomUUID(),
    }),
  )

  return created.id
}

function companyAddress(id: string): string {
  return `${ADDRESS}/companies/${id}`
}

function refAdd(w: ReferenceWorld, recordId: string, expectedRevision: number, address = companyAddress(COMPANY)): Record<string, unknown> {
  return {
    workspace_id: w.home.id,
    record_id: recordId,
    provider: 'kelpie',
    address,
    expected_revision: expectedRevision,
    change_summary: 'Link the note to its Kelpie company',
    sources: [...SOURCES],
  }
}

async function recordGet(w: ReferenceWorld, secret: string, recordId: string): Promise<z.infer<typeof recordGetSchema>> {
  return recordGetSchema.parse(await answer(w.app, secret, 'record_get', { workspace_id: w.home.id, record_id: recordId }))
}

describe('external reference tools over MCP (VEL-564)', () => {
  it('add a Kelpie company to a record, and record_get shows it with the kinds the type allows', async () => {
    const w = await world('xref-mcp-add')
    const noteId = await createNote(w, 'Note xref-mcp-add')

    const added = addAnswerSchema.parse(await answer(w.app, w.editorSecret, 'external_ref_add', refAdd(w, noteId, 1)))
    expect(added).toMatchObject({ record_id: noteId, revision: 2 })
    expect(added.ref).toMatchObject({ provider: 'kelpie', object_type: 'company', display_name: 'Acme Hosting', gone: false })

    const got = await recordGet(w, w.viewerSecret, noteId)
    expect(got.external_refs.map((ref) => ref.id)).toEqual([added.ref.id])
    expect(got.external_ref_kinds).toContainEqual({ provider: 'kelpie', object_type: 'company', label: 'Kelpie company', limit: 1 })
  })

  it('refuse a second company where the type allows one, and a change without sources', async () => {
    const w = await world('xref-mcp-refuse')
    const noteId = await createNote(w, 'Note xref-mcp-refuse')
    expect(addAnswerSchema.parse(await answer(w.app, w.editorSecret, 'external_ref_add', refAdd(w, noteId, 1)))).toMatchObject({ revision: 2 })

    expect(await refusal(w.app, w.editorSecret, 'external_ref_add', refAdd(w, noteId, 2, companyAddress(OTHER_COMPANY)))).toMatch(/^too_many_of_kind: /u)
    expect(await refusal(w.app, w.editorSecret, 'external_ref_add', refAdd(w, noteId, 2))).toMatch(/^duplicate: /u)

    const { sources: _sources, ...bare } = refAdd(w, noteId, 2)
    expect(await refusal(w.app, w.editorSecret, 'external_ref_add', bare)).toContain('sources: Required')
  })

  it('answer stale with the record as it is now when the revision has moved on', async () => {
    const w = await world('xref-mcp-stale')
    const noteId = await createNote(w, 'Note xref-mcp-stale')
    expect(addAnswerSchema.parse(await answer(w.app, w.editorSecret, 'external_ref_add', refAdd(w, noteId, 1)))).toMatchObject({ revision: 2 })

    const stale = await refusal(w.app, w.editorSecret, 'external_ref_add', refAdd(w, noteId, 1, companyAddress(OTHER_COMPANY)))
    expect(stale).toMatch(/^stale: /u)
    expect(stale).toContain('It is at revision 2 now.')
    expect(stale).toContain('Current record: {')
  })

  it('refuse a viewer, and a record the credential cannot find', async () => {
    const w = await world('xref-mcp-reach')
    const noteId = await createNote(w, 'Note xref-mcp-reach')

    expect(await refusal(w.app, w.viewerSecret, 'external_ref_add', refAdd(w, noteId, 1))).toMatch(/^forbidden: /u)
    expect(await refusal(w.app, w.editorSecret, 'external_ref_add', refAdd(w, randomUUID(), 1))).toMatch(/^not_found: /u)
  })

  it('answer the reason when Kelpie cannot answer, and never with the key', async () => {
    const w = await world('xref-mcp-down', { recordStatus: 503 })
    const noteId = await createNote(w, 'Note xref-mcp-down')

    const text = await refusal(w.app, w.editorSecret, 'external_ref_add', refAdd(w, noteId, 1))
    expect(text).toMatch(/^external_unavailable: /u)
    expect(text).toContain('kelpie_error')
    expect(text).not.toContain(KEY)
  })

  it('remove a reference, and record_get shows the record without it', async () => {
    const w = await world('xref-mcp-remove')
    const noteId = await createNote(w, 'Note xref-mcp-remove')
    const added = addAnswerSchema.parse(await answer(w.app, w.editorSecret, 'external_ref_add', refAdd(w, noteId, 1)))

    const removed = addAnswerSchema.parse(
      await answer(w.app, w.editorSecret, 'external_ref_remove', {
        workspace_id: w.home.id,
        record_id: noteId,
        ref_id: added.ref.id,
        expected_revision: 2,
        change_summary: 'Remove the company the note no longer uses',
        sources: [...SOURCES],
      }),
    )
    expect(removed).toMatchObject({ record_id: noteId, revision: 3, ref: { id: added.ref.id } })
    expect((await recordGet(w, w.viewerSecret, noteId)).external_refs).toEqual([])
  })

  it('lumen_guide answers the guide, and the same text is served as a resource', async () => {
    const w = await world('xref-mcp-guide')
    const { guide } = z.object({ guide: z.string() }).parse(await answer(w.app, w.viewerSecret, 'lumen_guide', {}))
    expect(guide).toContain('Kelpie references')
    expect(guide).toContain('external_ref_add')

    const listed = z
      .object({ resources: z.array(z.object({ uri: z.string() })) })
      .parse(await rpc(w.app, w.viewerSecret, JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'resources/list', params: {} })))
    expect(listed.resources.map((resource) => resource.uri)).toContain(LUMEN_GUIDE_URI)

    const read = z
      .object({ contents: z.tuple([z.object({ text: z.string() })]) })
      .parse(await rpc(w.app, w.viewerSecret, JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'resources/read', params: { uri: LUMEN_GUIDE_URI } })))
    expect(read.contents[0].text).toBe(guide)
  })
})
