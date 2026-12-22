import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { contractingEntity, record } from '../../db/schema/index.ts'
import { createAttachmentService } from '../../services/attachments.ts'
import { createLinkService } from '../../services/links.ts'
import type { LinkService } from '../../services/links.ts'
import { createRecordService } from '../../services/records.ts'
import type { CreateRecordInput, RecordService, RecordView } from '../../services/records.ts'
import { createTagService } from '../../services/tags.ts'
import { createTestApp, testApiKeyService, uniqueEmail } from '../../testing/auth.ts'
import { connectTestDatabase } from '../../testing/database.ts'
import type { TestDatabase } from '../../testing/database.ts'
import { FIXTURE_RECORD_TYPES, fixtureInstance } from '../../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../../testing/logger.ts'
import { ensureTestContractingEntity, okValue, recordCaller, TEST_CONTRACTING_ENTITY } from '../../testing/records.ts'
import type { AccountRecordCaller } from '../../testing/records.ts'
import { addMembership, createTestWorkspace } from '../../testing/workspaces.ts'
import type { TestWorkspace } from '../../testing/workspaces.ts'
import type { WorkspaceRole } from '../../workspaceRole.ts'
import { MCP_PATH } from '../mcpRoutes.ts'
import { createMemoryObjectStore } from '../../storage/memoryObjectStore.ts'
import { UNKNOWN_WORKSPACE_MESSAGE } from '../workspaceArgument.ts'
import { refusalText } from './recordAnswers.ts'

/**
 * The MCP read tools over HTTP against real Postgres, with the production
 * types (VEL-544): what they say about the types, finding a vendor by part of
 * its name, reading it with its links and history, paging, workspace
 * isolation, drafts kept from viewers, and restricted link ends.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
  await ensureTestContractingEntity(database.db)
})

afterAll(async () => {
  await database.close()
})

function records(): RecordService {
  return createRecordService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

function links(): LinkService {
  return createLinkService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

let nextId = 1

function toolCall(name: string, args: Readonly<Record<string, unknown>> = {}): string {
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

/** A tool's answer as sent: the one text block. */
async function answerText(app: Hono, secret: string, tool: string, args: Readonly<Record<string, unknown>> = {}): Promise<string> {
  return textResultSchema.parse(await rpc(app, secret, toolCall(tool, args))).content[0].text
}

async function answer(app: Hono, secret: string, tool: string, args: Readonly<Record<string, unknown>> = {}): Promise<unknown> {
  return JSON.parse(await answerText(app, secret, tool, args))
}

/** The message of a tool error. */
async function refusal(app: Hono, secret: string, tool: string, args: Readonly<Record<string, unknown>> = {}): Promise<string> {
  return toolErrorSchema.parse(await rpc(app, secret, toolCall(tool, args))).content[0].text
}

const ownerSchema = z.object({ id: z.string(), name: z.string().nullable() }).nullable()

const listAnswerSchema = z.object({
  records: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      status: z.string(),
      owner: ownerSchema,
      tags: z.array(z.string()),
      review_by: z.string().nullable(),
      archived: z.boolean(),
      columns: z.record(z.string(), z.unknown()),
    }),
  ),
  next_cursor: z.string().nullable(),
})

const farEndSchema = z.union([
  z
    .object({
      link_id: z.string().optional(),
      id: z.string(),
      workspace_id: z.string(),
      type: z.string(),
      title: z.string(),
      status: z.string(),
      archived: z.boolean(),
      note: z.string().optional(),
    })
    .strict(),
  z
    .object({
      link_id: z.string().optional(),
      restricted: z.literal(true),
      workspace_id: z.string(),
      workspace_name: z.string(),
      note: z.string().optional(),
    })
    .strict(),
])

const getAnswerSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  type: z.string(),
  title: z.string(),
  status: z.string(),
  owner: ownerSchema,
  tags: z.array(z.string()),
  revision: z.number(),
  archived: z.boolean(),
  fields: z.record(z.string(), z.unknown()),
  body: z.string(),
  links: z.array(z.object({ label: z.string(), kind: z.string(), direction: z.enum(['out', 'in']), derived: z.boolean(), records: z.array(farEndSchema) })),
  links_truncated: z.boolean(),
})

const historyAnswerSchema = z.object({
  revisions: z.array(
    z.object({
      revision: z.number(),
      at: z.iso.datetime(),
      actor: z.object({ kind: z.string(), name: z.string().nullable() }),
      surface: z.string(),
      summary: z.string().nullable(),
      sources: z.array(z.string()),
      reverted_from: z.number().nullable(),
    }),
  ),
  hidden_count: z.number(),
  next_cursor: z.string().nullable(),
})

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

/**
 * A person who is editor in `home` and viewer in `second`, with an editor key
 * and a viewer key. `elsewhere` is a workspace they cannot reach, with an
 * editor of its own. An owner must be a Person in the record's own workspace
 * (ADR-0031): `owner` owns the records in `home`, `elsewhereOwner` those in
 * `elsewhere`.
 */
interface ReadWorld {
  readonly app: Hono
  readonly home: TestWorkspace
  readonly second: TestWorkspace
  readonly elsewhere: TestWorkspace
  readonly person: AccountRecordCaller
  readonly elsewhereEditor: AccountRecordCaller
  /** A Person in `home`, written by `homeOwner`. */
  readonly owner: RecordView
  readonly homeOwner: AccountRecordCaller
  /** A Person in `elsewhere`, which the person cannot reach. */
  readonly elsewhereOwner: RecordView
  readonly editorKey: string
  readonly viewerKey: string
}

async function world(label: string): Promise<ReadWorld> {
  const home = await createTestWorkspace(database.db, `${label}-home`)
  const second = await createTestWorkspace(database.db, `${label}-second`)
  const elsewhere = await createTestWorkspace(database.db, `${label}-elsewhere`)
  const homeOwner = await member(home, `${label}-home-owner`, 'owner')
  await member(second, `${label}-second-owner`, 'owner')
  const elsewhereEditor = await member(elsewhere, `${label}-elsewhere-owner`, 'owner')
  const person = await member(home, `${label}-person`, 'editor')
  await addMembership(database.db, second.id, person.actor.account.id, 'viewer')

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
  const elsewhereOwner = await personIn(elsewhereEditor, elsewhere, `Secret Owner ${label}`)

  return {
    app: createTestApp(database.db, silentLogger),
    home,
    second,
    elsewhere,
    person,
    elsewhereEditor,
    owner,
    homeOwner,
    elsewhereOwner,
    editorKey: await keyFor(person, 'editor'),
    viewerKey: await keyFor(person, 'viewer'),
  }
}

function vendor(w: ReadWorld, title: string): CreateRecordInput {
  return {
    type: 'vendor',
    title,
    status: 'active',
    ownerId: w.owner.id,
    body: `# ${title}\n\nWhat we buy from them.`,
    fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01' },
    classification: 'internal',
  }
}

async function createIn(caller: AccountRecordCaller, workspace: TestWorkspace, input: CreateRecordInput): Promise<RecordView> {
  return okValue(await records().create(caller, workspace.slug, input))
}

describe('the read tools describe themselves from the registry (VEL-544)', () => {
  it('lists every read tool with a description, the type names in the type argument, and no output schema', async () => {
    const w = await world('mcpread-list')
    const listed = z
      .object({
        tools: z.array(
          z.object({
            name: z.string(),
            description: z.string(),
            inputSchema: z.object({ properties: z.record(z.string(), z.unknown()), required: z.array(z.string()).optional() }),
            outputSchema: z.unknown().optional(),
          }),
        ),
      })
      .parse(await rpc(w.app, w.viewerKey, JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/list', params: {} })))
    const byName = new Map(listed.tools.map((tool) => [tool.name, tool]))
    const typeNames = FIXTURE_RECORD_TYPES.types.map((type) => type.name)

    // The write tools (VEL-545) follow the read tools.
    expect([...byName.keys()].slice(0, 11)).toEqual([
      'workspaces_list',
      'lumen_guide',
      'types_list',
      'type_describe',
      'contracting_entities_list',
      'records_list',
      'record_get',
      'record_history',
      'record_link_history',
      'framework_coverage',
      'search',
    ])

    for (const tool of listed.tools) {
      expect(tool.description.length, tool.name).toBeGreaterThan(40)
      expect(tool.outputSchema, tool.name).toBeUndefined()
    }

    // types_list says what every type is for, from the registry.
    for (const type of FIXTURE_RECORD_TYPES.types) {
      expect(byName.get('types_list')?.description).toContain(type.description)
    }

    expect(byName.get('records_list')?.inputSchema.properties.type).toMatchObject({ enum: typeNames })
    expect(byName.get('type_describe')?.inputSchema.properties.type).toMatchObject({ enum: typeNames })
    expect(byName.get('records_list')?.inputSchema.required).toEqual(expect.arrayContaining(['workspace_id', 'type']))
    expect(byName.get('record_get')?.inputSchema.required).toEqual(expect.arrayContaining(['workspace_id', 'record_id']))
    expect(byName.get('types_list')?.inputSchema.properties).not.toHaveProperty('workspace_id')
  })

  it('answers types_list and type_describe from the registry', async () => {
    const w = await world('mcpread-types')

    // The descriptions are in the tool's description, so the answer leaves them out.
    const types = z
      .object({ types: z.array(z.object({ name: z.string(), statuses: z.array(z.string()), links: z.array(z.unknown()) }).strict()) })
      .parse(await answer(w.app, w.viewerKey, 'types_list'))
    expect(types.types.map((type) => type.name)).toEqual(FIXTURE_RECORD_TYPES.types.map((type) => type.name))
    expect(types.types.find((type) => type.name === 'system')?.links).toContainEqual({ kind: 'hosted_on', to: 'vendor', label: 'Hosted on' })
    // A link a type makes once says so; others leave `single` out (VEL-608).
    expect(types.types.find((type) => type.name === 'contract')?.links).toEqual([{ kind: 'for', to: 'vendor', label: 'For', single: true }])
    const contract = z.record(z.string(), z.unknown()).parse(await answer(w.app, w.viewerKey, 'type_describe', { type: 'contract' }))
    expect(contract.links).toEqual([{ kind: 'for', to: 'vendor', label: 'For', single: true }])

    const described = z.record(z.string(), z.unknown()).parse(await answer(w.app, w.viewerKey, 'type_describe', { type: 'vendor' }))
    expect(described).toMatchObject({
      name: 'vendor',
      hidden_statuses: ['ended'],
      owner_required: true,
      default_sort: 'field:renewalDate',
      list_columns: ['contractingEntities', 'renewalDate'],
      fields: { type: 'object', properties: { contractingEntities: { items: { 'x-lumen-contracting-entity': true } }, renewalDate: {} } },
    })
    expect(described.sorts).toEqual(expect.arrayContaining(['updated', 'title', 'field:renewalDate']))
    expect(described.linked_from).toContainEqual({ kind: 'hosted_on', from: 'system', label: 'Hosts' })
    expect(described.linked_from).toContainEqual({ kind: 'for', from: 'contract', label: 'Contracts' })
    expect(described.fields).not.toHaveProperty('$schema')
    expect(described.description).toBe(FIXTURE_RECORD_TYPES.find('vendor')?.description)
    // A date field keeps its format and drops the long pattern that says the same.
    const renewal = z.object({ properties: z.object({ renewalDate: z.record(z.string(), z.unknown()) }) }).parse(described.fields).properties.renewalDate
    expect(renewal).toMatchObject({ type: 'string', format: 'date' })
    expect(renewal).not.toHaveProperty('pattern')

    const page = z.record(z.string(), z.unknown()).parse(await answer(w.app, w.viewerKey, 'type_describe', { type: 'page' }))
    expect(page).toMatchObject({ editor_only_statuses: ['draft'], body_required: true })

    const unknown = toolErrorSchema.parse(await rpc(w.app, w.viewerKey, toolCall('type_describe', { type: 'spaceship' })))
    expect(unknown.isError).toBe(true)
  })

  it('names no seeded workspace in tool descriptions, Person field help or the owner refusals (ADR-0031)', async () => {
    const w = await world('mcpread-no-workspace-names')
    const texts = [
      JSON.stringify(await rpc(w.app, w.viewerKey, JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/list', params: {} }))),
      ...(await Promise.all(['person', 'vendor', 'system'].map(async (type) => JSON.stringify(await answer(w.app, w.viewerKey, 'type_describe', { type }))))),
      ...(['invalid_owner', 'owner_required', 'manager_invalid', 'email_taken'] as const).map((refusal) => refusalText(refusal, [])),
    ]

    for (const seed of fixtureInstance.settings.seedWorkspaces) {
      for (const text of texts) {
        expect(text, seed.name).not.toContain(seed.name)
      }
    }
  })

  it('lists the contracting entities, archived ones marked, as compact JSON with no workspace argument (ADR-0025)', async () => {
    const w = await world('mcpread-entities')
    const archivedKey = `mcp_${randomUUID().replaceAll('-', '')}`
    await database.db.insert(contractingEntity).values({ id: randomUUID(), key: archivedKey, name: `Archived ${archivedKey}`, archivedAt: new Date() })

    const listed = z
      .object({ contracting_entities: z.array(z.object({ key: z.string(), name: z.string(), archived: z.boolean() }).strict()) })
      .parse(await answer(w.app, w.viewerKey, 'contracting_entities_list'))

    expect(listed.contracting_entities).toContainEqual({ key: TEST_CONTRACTING_ENTITY, name: 'Test contracting entity', archived: false })
    expect(listed.contracting_entities).toContainEqual({ key: archivedKey, name: `Archived ${archivedKey}`, archived: true })
    expect(await answerText(w.app, w.viewerKey, 'contracting_entities_list')).not.toContain('\n')
  })
})

describe('records_list (VEL-544)', () => {
  it('finds a vendor by part of its name, ignoring case, only in the workspace named', async () => {
    const w = await world('mcpread-find')
    const acme = await createIn(w.person, w.home, vendor(w, 'Acme Hosting'))
    await createIn(w.person, w.home, vendor(w, 'Other Supplier'))
    await createIn(w.elsewhereEditor, w.elsewhere, { ...vendor(w, 'Acme Elsewhere'), ownerId: w.elsewhereOwner.id })

    const found = listAnswerSchema.parse(await answer(w.app, w.viewerKey, 'records_list', { workspace_id: w.home.id, type: 'vendor', title: 'aCmE' }))

    expect(found.records).toEqual([
      {
        id: acme.id,
        title: 'Acme Hosting',
        status: 'active',
        owner: { id: w.owner.id, name: w.owner.title },
        tags: [],
        review_by: acme.reviewBy,
        archived: false,
        columns: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01' },
      },
    ])
    expect(found.next_cursor).toBeNull()

    // A workspace the key cannot reach is refused like one that does not exist.
    expect(await refusal(w.app, w.viewerKey, 'records_list', { workspace_id: w.elsewhere.id, type: 'vendor' })).toBe(UNKNOWN_WORKSPACE_MESSAGE)
    // The other workspace the key reaches holds none of them.
    expect(listAnswerSchema.parse(await answer(w.app, w.viewerKey, 'records_list', { workspace_id: w.second.id, type: 'vendor' })).records).toEqual([])
  })

  it('pages with next_cursor and refuses what the service refuses, naming the argument', async () => {
    const w = await world('mcpread-page')
    for (const title of ['Alpha', 'Bravo', 'Charlie']) {
      await createIn(w.person, w.home, vendor(w, title))
    }
    const page = async (args: Readonly<Record<string, unknown>>) =>
      listAnswerSchema.parse(await answer(w.app, w.viewerKey, 'records_list', { workspace_id: w.home.id, type: 'vendor', sort: 'title', limit: 2, ...args }))

    const first = await page({})
    expect(first.records.map((row) => row.title)).toEqual(['Alpha', 'Bravo'])
    const second = await page({ cursor: first.next_cursor })
    expect(second.records.map((row) => row.title)).toEqual(['Charlie'])
    expect(second.next_cursor).toBeNull()

    const refused = async (args: Readonly<Record<string, unknown>>) => refusal(w.app, w.viewerKey, 'records_list', { workspace_id: w.home.id, type: 'vendor', ...args })
    expect(await refused({ status: 'bankrupt' })).toMatch(/^invalid_status: /u)
    expect(await refused({ cursor: first.next_cursor, sort: 'updated' })).toMatch(/^invalid_cursor: /u)
    expect(await refused({ sort: 'field:contractingEntities' })).toMatch(/^invalid_input .*sort: /u)
    expect(await refused({ title: '   ' })).toMatch(/^invalid_title: /u)
    expect(await refused({ sort: 'newest' })).toMatch(/^invalid_input sort: /u)
    // The two service inputs the tool's schema does not check first come back under the tool's own names.
    expect(await refused({ owner_id: 'a\u0000b' })).toMatch(/^invalid_input owner_id: /u)
    expect(await refused({ tag: 'a​b' })).toMatch(/^invalid_input tag: /u)
  })

  it('trims the title before its length check, as REST does (VEL-544)', async () => {
    const w = await world('mcpread-title-trim')
    const padded = ` ${'x'.repeat(200)}`

    expect(listAnswerSchema.parse(await answer(w.app, w.viewerKey, 'records_list', { workspace_id: w.home.id, type: 'vendor', title: padded })).records).toEqual([])
    expect(await refusal(w.app, w.viewerKey, 'records_list', { workspace_id: w.home.id, type: 'vendor', title: 'x'.repeat(201) })).not.toBe('')
  })

  it('filters by a tag’s name, ignoring case, archived tags too, and refuses a name with no tag (VEL-544)', async () => {
    const w = await world('mcpread-tag')
    const tagService = createTagService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
    const tagged = await tagService.create(w.person, w.home.slug, { name: 'Surveying' })
    const old = await tagService.create(w.person, w.home.slug, { name: 'Old area' })

    if (tagged.kind !== 'ok' || old.kind !== 'ok') {
      throw new Error('Could not create the tags')
    }

    const hosting = await createIn(w.person, w.home, { ...vendor(w, 'Acme Hosting'), tagIds: [tagged.value.id, old.value.id] })
    await createIn(w.person, w.home, vendor(w, 'Untagged'))
    await tagService.archive(w.person, w.home.slug, old.value.id)
    const byTag = async (tag: string) =>
      listAnswerSchema.parse(await answer(w.app, w.viewerKey, 'records_list', { workspace_id: w.home.id, type: 'vendor', tag })).records

    expect((await byTag('SURVEYING')).map((row) => row.id)).toEqual([hosting.id])
    expect((await byTag('old area')).map((row) => row.id)).toEqual([hosting.id])
    expect((await byTag('old area'))[0]?.tags).toEqual(['Old area', 'Surveying'])
    expect(await refusal(w.app, w.viewerKey, 'records_list', { workspace_id: w.home.id, type: 'vendor', tag: 'Fleet' })).toBe(
      'tag_invalid: This workspace has no tag with that name. Tag names match ignoring case. tag: No tag named "Fleet" in this workspace',
    )
  })
})

describe('owner names in records_list and record_get (VEL-544)', () => {
  /** The owner answer from both tools, which must agree. */
  async function ownerAnswers(w: ReadWorld, secret: string, recordId: string) {
    const listed = listAnswerSchema
      .parse(await answer(w.app, secret, 'records_list', { workspace_id: w.home.id, type: 'vendor' }))
      .records.find((row) => row.id === recordId)?.owner
    const got = getAnswerSchema.parse(await answer(w.app, secret, 'record_get', { workspace_id: w.home.id, record_id: recordId })).owner

    expect(listed).toEqual(got)
    return got
  }

  it('name the owner, archived or not, for a credential that reads the Person’s workspace, the same in both tools', async () => {
    const w = await world('mcpread-owner')
    const hosted = await createIn(w.person, w.home, vendor(w, 'Acme Hosting'))

    expect(await ownerAnswers(w, w.viewerKey, hosted.id)).toEqual({ id: w.owner.id, name: w.owner.title })

    okValue(await records().archive(w.homeOwner, w.home.slug, w.owner.id, { expectedRevision: w.owner.revision }))

    // The Person is in the record's own workspace, so whoever reads the record reads them too.
    expect(await ownerAnswers(w, w.viewerKey, hosted.id)).toEqual({ id: w.owner.id, name: w.owner.title })
  })

  it('do not name an owner in a workspace the key cannot reach, nor show them on the owner link (ADR-0031)', async () => {
    const w = await world('mcpread-owner-out-of-scope')
    const hosted = await createIn(w.person, w.home, vendor(w, 'Acme Hosting'))
    // A record from before ADR-0031 can still name an owner in another workspace. The service refuses such a write now, so set it directly.
    await database.db.update(record).set({ ownerId: w.elsewhereOwner.id }).where(eq(record.id, hosted.id))

    const text = await answerText(w.app, w.viewerKey, 'record_get', { workspace_id: w.home.id, record_id: hosted.id })
    expect(text).not.toContain(w.elsewhereOwner.title)
    expect(await ownerAnswers(w, w.viewerKey, hosted.id)).toEqual({ id: w.elsewhereOwner.id, name: null })
    expect(getAnswerSchema.parse(JSON.parse(text)).links.find((group) => group.kind === 'owned_by')?.records).toEqual([
      { restricted: true, workspace_id: w.elsewhere.id, workspace_name: w.elsewhere.name },
    ])
  })
})

describe('a viewer and a draft page (VEL-544, ADR-0011)', () => {
  it('never shows a draft page to a viewer key, through records_list, record_get or record_history', async () => {
    const w = await world('mcpread-draft')
    const draftTitle = `Draft plan ${randomUUID()}`
    const draft = await createIn(w.person, w.home, {
      type: 'page',
      title: draftTitle,
      status: 'draft',
      ownerId: w.owner.id,
      body: '# Not yet',
      fields: {},
      classification: 'internal',
    })

    const editorList = listAnswerSchema.parse(await answer(w.app, w.editorKey, 'records_list', { workspace_id: w.home.id, type: 'page' }))
    expect(editorList.records.map((row) => row.id)).toEqual([draft.id])

    const viewerList = await answerText(w.app, w.viewerKey, 'records_list', { workspace_id: w.home.id, type: 'page' })
    expect(listAnswerSchema.parse(JSON.parse(viewerList)).records).toEqual([])
    expect(viewerList).not.toContain(draftTitle)

    const unknownId = randomUUID()
    for (const tool of ['record_get', 'record_history']) {
      const hidden = await refusal(w.app, w.viewerKey, tool, { workspace_id: w.home.id, record_id: draft.id })
      expect(hidden, tool).toMatch(/^not_found: /u)
      expect(hidden, tool).toBe(await refusal(w.app, w.viewerKey, tool, { workspace_id: w.home.id, record_id: unknownId }))
    }
  })
})

describe('record_get (VEL-544)', () => {
  it('reads a record with its links grouped, and a link from an unreachable workspace as a restricted end with no title', async () => {
    const w = await world('mcpread-get')
    const hosted = await createIn(w.person, w.home, vendor(w, 'Acme Hosting'))
    const app = await createIn(w.person, w.home, { type: 'system', title: 'Rota app', status: 'live', ownerId: w.owner.id, body: '', fields: {}, classification: 'internal' })
    const hostedOn = okValue(await links().create(w.person, w.home.slug, app.id, { targetId: hosted.id, kind: 'hosted_on', note: 'production' }))

    // An editor of both the unreachable workspace and home links a secret project to the vendor.
    const secretTitle = `Secret project ${randomUUID()}`
    const linker = await member(w.elsewhere, 'mcpread-get-linker', 'editor')
    await addMembership(database.db, w.home.id, linker.actor.account.id, 'viewer')
    const secret = await createIn(linker, w.elsewhere, { type: 'project', title: secretTitle, status: 'active', ownerId: w.elsewhereOwner.id, body: '', fields: {} })
    okValue(await links().create(linker, w.elsewhere.slug, secret.id, { targetId: hosted.id, kind: 'depends_on', note: 'secret note' }))

    const text = await answerText(w.app, w.viewerKey, 'record_get', { workspace_id: w.home.id, record_id: hosted.id })
    const got = getAnswerSchema.parse(JSON.parse(text))

    expect(got).toMatchObject({
      id: hosted.id,
      workspace_id: w.home.id,
      type: 'vendor',
      title: 'Acme Hosting',
      status: 'active',
      revision: 1,
      archived: false,
      body: hosted.body,
      fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01' },
      owner: { id: w.owner.id, name: w.owner.title },
    })
    expect(got.links).toEqual([
      {
        label: 'Owner',
        kind: 'owned_by',
        direction: 'out',
        derived: true,
        records: [{ id: w.owner.id, workspace_id: w.home.id, type: 'person', title: w.owner.title, status: w.owner.status, archived: false }],
      },
      {
        label: 'Hosts',
        kind: 'hosted_on',
        direction: 'in',
        derived: false,
        // The link's source is in reach, so it carries the id link_delete takes on that source (VEL-545).
        records: [{ link_id: hostedOn.id, id: app.id, workspace_id: w.home.id, type: 'system', title: 'Rota app', status: 'live', archived: false, note: 'production' }],
      },
      {
        label: 'Projects that depend on it',
        kind: 'depends_on',
        direction: 'in',
        derived: false,
        records: [{ restricted: true, workspace_id: w.elsewhere.id, workspace_name: w.elsewhere.name }],
      },
    ])
    expect(got.links_truncated).toBe(false)
    expect(text).not.toContain(secretTitle)
    expect(text).not.toContain(secret.id)
    expect(text).not.toContain('secret note')
  })

  it('refuses a record in another workspace the key reaches, named with the wrong workspace_id', async () => {
    const w = await world('mcpread-wrongws')
    const hosted = await createIn(w.person, w.home, vendor(w, 'Acme Hosting'))

    expect(await refusal(w.app, w.viewerKey, 'record_get', { workspace_id: w.second.id, record_id: hosted.id })).toMatch(/^not_found: /u)
  })

  it('answers not_found, never internal_error, for a record id holding a NUL (VEL-544)', async () => {
    const w = await world('mcpread-nul')
    const unknown = await refusal(w.app, w.viewerKey, 'record_get', { workspace_id: w.home.id, record_id: randomUUID() })

    expect(await refusal(w.app, w.viewerKey, 'record_get', { workspace_id: w.home.id, record_id: 'a\u0000b' })).toBe(unknown)
    expect(await refusal(w.app, w.viewerKey, 'record_history', { workspace_id: w.home.id, record_id: 'a\u0000b' })).toBe(unknown)
  })

  it('reads an archived record (VEL-544)', async () => {
    const w = await world('mcpread-archived')
    const hosted = await createIn(w.person, w.home, vendor(w, 'Acme Hosting'))
    okValue(await records().archive(w.person, w.home.slug, hosted.id, { expectedRevision: 1 }))

    const got = getAnswerSchema.parse(await answer(w.app, w.viewerKey, 'record_get', { workspace_id: w.home.id, record_id: hosted.id }))
    expect(got).toMatchObject({ id: hosted.id, archived: true, revision: 2 })
    expect(got.links.map((group) => group.label)).toEqual(['Owner'])
  })

  it('lists the record’s attachments as metadata, never their bytes or storage keys (VEL-530)', async () => {
    const w = await world('mcpread-attachments')
    const hosted = await createIn(w.person, w.home, vendor(w, 'Acme Hosting'))
    const store = createMemoryObjectStore()
    const attachments = createAttachmentService({ db: database.db, registry: FIXTURE_RECORD_TYPES, store, maxBytes: 1_048_576, logger: silentLogger, now: () => new Date() })
    const bytes = new TextEncoder().encode('%PDF-1.7 contract bytes')
    const uploaded = okValue(await attachments.upload(w.person, w.home.slug, hosted.id, { fileName: 'contract.pdf', contentType: 'application/pdf', bytes }))

    const text = await answerText(w.app, w.viewerKey, 'record_get', { workspace_id: w.home.id, record_id: hosted.id })
    const got = z
      .object({ attachments: z.array(z.record(z.string(), z.unknown())), attachments_truncated: z.boolean() })
      .parse(JSON.parse(text))

    expect(got.attachments).toEqual([
      { id: uploaded.id, file_name: 'contract.pdf', content_type: 'application/pdf', size_bytes: bytes.byteLength, created_at: uploaded.createdAt.toISOString() },
    ])
    expect(got.attachments_truncated).toBe(false)
    expect(text).not.toContain('contract bytes')
    expect(text).not.toContain('attachments/')
  })

  it('answers an empty attachment list for a record with none (VEL-530)', async () => {
    const w = await world('mcpread-noattachments')
    const hosted = await createIn(w.person, w.home, vendor(w, 'Acme Hosting'))

    expect(await answer(w.app, w.viewerKey, 'record_get', { workspace_id: w.home.id, record_id: hosted.id })).toMatchObject({ attachments: [], attachments_truncated: false })
  })
})

describe('record_history (VEL-544)', () => {
  it('shows each revision’s actor, surface, summary and sources, newest first, in pages', async () => {
    const w = await world('mcpread-history')
    const hosted = await createIn(w.person, w.home, vendor(w, 'Acme Hosting'))
    const fromMcp = { ...w.person, surface: 'mcp' as const }
    okValue(
      await records().update(fromMcp, w.home.slug, hosted.id, {
        expectedRevision: 1,
        changes: { body: '# Acme Hosting\n\nRenewed for two years.' },
        summary: 'Record the renewal',
        sources: ['https://example.com/contracts/acme'],
      }),
    )

    const all = historyAnswerSchema.parse(await answer(w.app, w.viewerKey, 'record_history', { workspace_id: w.home.id, record_id: hosted.id }))
    expect(all.revisions).toEqual([
      {
        revision: 2,
        at: expect.any(String),
        actor: { kind: 'account', name: w.person.actor.account.name },
        surface: 'mcp',
        summary: 'Record the renewal',
        sources: ['https://example.com/contracts/acme'],
        reverted_from: null,
      },
      { revision: 1, at: expect.any(String), actor: { kind: 'account', name: w.person.actor.account.name }, surface: 'api', summary: null, sources: [], reverted_from: null },
    ])
    expect(all.hidden_count).toBe(0)
    expect(all.next_cursor).toBeNull()

    const first = historyAnswerSchema.parse(await answer(w.app, w.viewerKey, 'record_history', { workspace_id: w.home.id, record_id: hosted.id, limit: 1 }))
    expect(first.revisions.map((row) => row.revision)).toEqual([2])
    const second = historyAnswerSchema.parse(
      await answer(w.app, w.viewerKey, 'record_history', { workspace_id: w.home.id, record_id: hosted.id, limit: 1, cursor: first.next_cursor }),
    )
    expect(second.revisions.map((row) => row.revision)).toEqual([1])
    expect(second.next_cursor).toBeNull()
  })

  it('shows reverted_from on a revert (VEL-544)', async () => {
    const w = await world('mcpread-revert')
    const hosted = await createIn(w.person, w.home, vendor(w, 'Acme Hosting'))
    okValue(await records().update(w.person, w.home.slug, hosted.id, { expectedRevision: 1, changes: { body: '# Changed' } }))
    okValue(await records().revert(w.person, w.home.slug, hosted.id, { expectedRevision: 2, toRevision: 1, summary: 'Undo the change' }))

    const history = historyAnswerSchema.parse(await answer(w.app, w.viewerKey, 'record_history', { workspace_id: w.home.id, record_id: hosted.id }))
    expect(history.revisions.map((row) => [row.revision, row.reverted_from, row.summary])).toEqual([
      [3, 1, 'Undo the change'],
      [2, null, null],
      [1, null, null],
    ])
  })

  it('counts the revisions a viewer may not see, made while a page was a draft (VEL-544)', async () => {
    const w = await world('mcpread-hidden')
    const page = await createIn(w.person, w.home, { type: 'page', title: 'Leave policy', status: 'draft', ownerId: w.owner.id, body: '# Draft', fields: {}, classification: 'internal' })
    okValue(await records().update(w.person, w.home.slug, page.id, { expectedRevision: 1, changes: { status: 'published' } }))

    const viewer = historyAnswerSchema.parse(await answer(w.app, w.viewerKey, 'record_history', { workspace_id: w.home.id, record_id: page.id }))
    expect(viewer.revisions.map((row) => row.revision)).toEqual([2])
    expect(viewer.hidden_count).toBe(1)

    const editor = historyAnswerSchema.parse(await answer(w.app, w.editorKey, 'record_history', { workspace_id: w.home.id, record_id: page.id }))
    expect(editor.revisions.map((row) => row.revision)).toEqual([2, 1])
    expect(editor.hidden_count).toBe(0)
  })
})

describe('the VEL-544 done check', () => {
  it('discovers the types, finds a vendor by name, and reads it with its links and history, from the answers alone', async () => {
    const w = await world('mcpread-done')
    await createIn(w.person, w.home, vendor(w, 'Northwind Cloud'))

    const workspaces = z.object({ workspaces: z.array(z.object({ id: z.string(), slug: z.string() })) }).parse(await answer(w.app, w.viewerKey, 'workspaces_list'))
    const workspaceId = workspaces.workspaces.find((entry) => entry.slug === w.home.slug)?.id

    // What each type is for is in the types_list tool's description.
    const tools = z
      .object({ tools: z.array(z.object({ name: z.string(), description: z.string() })) })
      .parse(await rpc(w.app, w.viewerKey, JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/list', params: {} })))
    const typesDescription = tools.tools.find((tool) => tool.name === 'types_list')?.description ?? ''
    const vendorType = /([a-z_]+): A system or service provider we buy from/u.exec(typesDescription)?.[1]
    expect(vendorType).toBe('vendor')
    const types = z.object({ types: z.array(z.object({ name: z.string() })) }).parse(await answer(w.app, w.viewerKey, 'types_list'))
    expect(types.types.map((type) => type.name)).toContain(vendorType)

    const found = listAnswerSchema.parse(await answer(w.app, w.viewerKey, 'records_list', { workspace_id: workspaceId, type: vendorType, title: 'northwind' }))
    const id = found.records[0]?.id

    const got = getAnswerSchema.parse(await answer(w.app, w.viewerKey, 'record_get', { workspace_id: workspaceId, record_id: id }))
    expect(got).toMatchObject({ title: 'Northwind Cloud', type: 'vendor' })
    expect(got.links.map((group) => group.label)).toEqual(['Owner'])

    const history = historyAnswerSchema.parse(await answer(w.app, w.viewerKey, 'record_history', { workspace_id: workspaceId, record_id: id }))
    expect(history.revisions.map((row) => row.revision)).toEqual([got.revision])
  })
})
