import { randomUUID } from 'node:crypto'

import { eq, sql } from 'drizzle-orm'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { Caller } from '../actor.ts'
import type { OAuthGrantPrincipal } from '../actor.ts'
import { apiKeyTable, externalRef, oauthClient, oauthConnection, oauthConnectionWorkspace, recordRevision } from '../db/schema/index.ts'
import { createKelpieClient } from '../kelpie/kelpieClient.ts'
import { createRecordTypeRegistry } from '../records/recordTypes.ts'
import { testApiKeyService } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { fakeKelpie, testExternalRefService, testKelpieService } from '../testing/kelpie.ts'
import { silentLogger } from '../testing/logger.ts'
import {
  TEST_EVENT_TYPE,
  TEST_NOTE_TYPE,
  TEST_PERSON_TYPE,
  createRecordTeam,
  okValue,
  recordCaller,
  testNote,
  testRecordService,
  testRecordTypes,
} from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { createRecordService } from './records.ts'
import { ACTIVITY_WINDOW_DEFAULT_MS, createActivityService, decodeActivityCursor, encodeActivityCursor, windowOf } from './activity.ts'
import type { ActivityRequest } from './activity.ts'

/**
 * The activity feed (VEL-551): what changed in one workspace, from revisions.
 * Each test makes its own team, so its feed holds only the changes it made,
 * after the one that made the team's Person. Most tests read notes only.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const PROVENANCE = { summary: 'Add the note', sources: ['https://example.com/source'] }

function feed(registry = testRecordTypes) {
  return createActivityService({ db: database.db, registry, now: () => new Date() })
}

function request(workspaceSlug: string, overrides: Partial<ActivityRequest> = {}): ActivityRequest {
  return {
    workspaceSlug,
    recordType: null,
    surface: null,
    actorAccountId: null,
    agents: false,
    from: null,
    to: null,
    cursor: null,
    limit: null,
    ...overrides,
  }
}

/** An editor API key of the team's editor, acting on the MCP surface. */
async function apiKeyCaller(team: RecordTeam, name: string): Promise<Caller> {
  const created = okValue(await testApiKeyService(database.db).createMine(team.editor, { name, role: 'editor' }))

  return { actor: { kind: 'api_key', key: { keyId: created.key.id, accountId: team.editor.actor.account.id, role: 'editor' } }, surface: 'mcp' }
}

/** An MCP client's connection to the team's workspace, with a write grant. Its name and host come from the test. */
async function oauthCaller(team: RecordTeam, options: { readonly clientName: string | null; readonly clientHost: string | null }): Promise<Caller> {
  const clientId = `client-${randomUUID()}`
  const connectionId = randomUUID()
  const accountId = team.editor.actor.account.id
  const grant: OAuthGrantPrincipal = { connectionId, accountId, clientId, access: 'write' }

  await database.db.insert(oauthClient).values({ id: randomUUID(), clientId, redirectUris: ['http://127.0.0.1:1/callback'], name: options.clientName })
  await database.db.insert(oauthConnection).values({
    id: connectionId,
    accountId,
    clientId,
    access: 'write',
    clientHost: options.clientHost,
    createdAt: new Date(),
    authorizationCodeId: randomUUID(),
  })
  await database.db.insert(oauthConnectionWorkspace).values({ connectionId, workspaceId: team.workspace.id })

  return { actor: { kind: 'oauth_grant', grant }, surface: 'mcp' }
}

describe('the feed of one workspace', () => {
  it("lists the workspace's changes newest first, with who made each and through which surface", async () => {
    const team = await createRecordTeam(database.db, 'feed-order')
    const records = testRecordService(database.db)
    const first = okValue(await records.create(team.editor, team.workspace.slug, testNote(team, { title: 'First note' })))
    okValue(await records.create(team.owner, team.workspace.slug, testNote(team, { title: 'Second note' })))

    const page = okValue(await feed().list(team.viewer, request(team.workspace.slug)))

    expect(page.changes.map((change) => change.title)).toEqual(['Second note', 'First note', team.person.title])
    expect(page.changes[1]).toMatchObject({
      recordId: first.id,
      recordType: TEST_NOTE_TYPE.name,
      revision: 1,
      surface: 'api',
      actor: { kind: 'account', accountId: team.editor.actor.account.id, credential: null },
    })
    expect(page.hiddenCount).toBe(0)
  })

  it('answers not found for a workspace the caller cannot reach, and for a workspace that does not exist', async () => {
    const team = await createRecordTeam(database.db, 'feed-scope')
    const outsider = await recordCaller(database.db, 'feed-scope-outsider')

    expect(await feed().list(outsider, request(team.workspace.slug))).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(await feed().list(team.viewer, request('no-such-workspace'))).toEqual({ kind: 'refused', refusal: 'not_found' })
  })

  it('hides from a viewer the changes made while a record was a draft, and counts them once the record is published', async () => {
    const team = await createRecordTeam(database.db, 'feed-drafts')
    const registry = createRecordTypeRegistry([{ ...TEST_NOTE_TYPE, editorOnlyStatuses: ['draft'] }, TEST_PERSON_TYPE, TEST_EVENT_TYPE], testRecordTypes.providers)
    const records = createRecordService({ db: database.db, registry, logger: silentLogger, now: () => new Date() })
    okValue(await records.create(team.editor, team.workspace.slug, testNote(team, { title: 'Draft note', status: 'draft' })))
    const drafted = okValue(await records.create(team.editor, team.workspace.slug, testNote(team, { title: 'Drafted note', status: 'draft' })))
    okValue(await records.update(team.editor, team.workspace.slug, drafted.id, { expectedRevision: 1, changes: { status: 'published' } }))
    okValue(await records.create(team.editor, team.workspace.slug, testNote(team, { title: 'Published note', status: 'published' })))

    const forViewer = okValue(await feed(registry).list(team.viewer, request(team.workspace.slug, { recordType: TEST_NOTE_TYPE.name })))
    const forEditor = okValue(await feed(registry).list(team.editor, request(team.workspace.slug, { recordType: TEST_NOTE_TYPE.name })))

    expect(forViewer.changes.map((change) => [change.title, change.revision])).toEqual([
      ['Published note', 1],
      ['Drafted note', 2],
    ])
    // The note that is still a draft is not counted: a count would tell the viewer it exists (ADR-0011).
    expect(forViewer.hiddenCount).toBe(1)
    expect(forEditor.changes.map((change) => [change.title, change.revision])).toEqual([
      ['Published note', 1],
      ['Drafted note', 2],
      ['Drafted note', 1],
      ['Draft note', 1],
    ])
    expect(forEditor.hiddenCount).toBe(0)
  })

  it('filters by record type, by surface, by the person acted for, and to agents only', async () => {
    const team = await createRecordTeam(database.db, 'feed-filters')
    const records = testRecordService(database.db)
    okValue(await records.create(team.editor, team.workspace.slug, testNote(team, { title: 'Typed note' })))
    const agent = await apiKeyCaller(team, 'filter-agent')
    okValue(await records.create(agent, team.workspace.slug, { ...testNote(team, { title: 'Agent note' }), ...PROVENANCE }))
    const titles = async (overrides: Partial<ActivityRequest>) =>
      okValue(await feed().list(team.viewer, request(team.workspace.slug, overrides))).changes.map((change) => change.title)

    expect(await titles({ recordType: TEST_NOTE_TYPE.name })).toEqual(['Agent note', 'Typed note'])
    expect(await titles({ recordType: TEST_EVENT_TYPE.name })).toEqual([])
    expect(await titles({ surface: 'mcp' })).toEqual(['Agent note'])
    expect(await titles({ agents: true })).toEqual(['Agent note'])
    expect(await titles({ actorAccountId: team.editor.actor.account.id })).toEqual(['Agent note', 'Typed note'])
    expect(await titles({ actorAccountId: team.viewer.actor.account.id })).toEqual([])
  })

  it('refuses a filter that contradicts itself, and a type the registry does not hold', async () => {
    const team = await createRecordTeam(database.db, 'feed-bad-filter')

    expect(await feed().list(team.viewer, request(team.workspace.slug, { agents: true, actorAccountId: team.editor.actor.account.id }))).toEqual({
      kind: 'refused',
      refusal: 'invalid_filter',
    })
    expect(await feed().list(team.viewer, request(team.workspace.slug, { recordType: 'not_a_type' }))).toEqual({
      kind: 'refused',
      refusal: 'unknown_type',
    })
  })

  it('pages with a cursor, with no change repeated or missed', async () => {
    const team = await createRecordTeam(database.db, 'feed-paging')
    const records = testRecordService(database.db)
    for (const title of ['One', 'Two', 'Three']) {
      okValue(await records.create(team.editor, team.workspace.slug, testNote(team, { title })))
    }

    const first = okValue(await feed().list(team.viewer, request(team.workspace.slug, { recordType: TEST_NOTE_TYPE.name, limit: 2 })))
    const second = okValue(await feed().list(team.viewer, request(team.workspace.slug, { recordType: TEST_NOTE_TYPE.name, limit: 2, cursor: first.nextCursor })))

    expect(first.changes.map((change) => change.title)).toEqual(['Three', 'Two'])
    expect(first.nextCursor).not.toBeNull()
    expect(second.changes.map((change) => change.title)).toEqual(['One'])
    expect(second.nextCursor).toBeNull()
  })

  it('refuses a window that ends before it starts, one longer than a year, a date that is not an instant, and a cursor it did not make', async () => {
    const team = await createRecordTeam(database.db, 'feed-bad-window')
    const refusal = async (overrides: Partial<ActivityRequest>) => {
      const outcome = await feed().list(team.viewer, request(team.workspace.slug, overrides))

      return outcome.kind === 'refused' ? outcome.refusal : outcome.kind
    }

    expect(await refusal({ from: '2030-01-02T00:00:00.000Z', to: '2030-01-01T00:00:00.000Z' })).toBe('invalid_window')
    expect(await refusal({ from: '2020-01-01T00:00:00.000Z', to: '2025-01-01T00:00:00.000Z' })).toBe('invalid_window')
    expect(await refusal({ from: 'yesterday' })).toBe('invalid_filter')
    expect(await refusal({ cursor: Buffer.from('not a cursor').toString('base64url') })).toBe('invalid_cursor')
  })

  it("names an API key by its name, and says so when the key is deleted", async () => {
    const team = await createRecordTeam(database.db, 'feed-key-name')
    const records = testRecordService(database.db)
    const agent = await apiKeyCaller(team, 'laptop agent')
    okValue(await records.create(agent, team.workspace.slug, { ...testNote(team, { title: 'Keyed note' }), ...PROVENANCE }))

    const named = okValue(await feed().list(team.viewer, request(team.workspace.slug)))
    expect(named.changes[0]).toMatchObject({
      actor: { kind: 'api_key', accountId: team.editor.actor.account.id, credential: { kind: 'api_key', name: 'laptop agent', deleted: false } },
    })

    if (agent.actor.kind !== 'api_key') {
      throw new Error('The test caller must be an API key')
    }
    await database.db.delete(apiKeyTable).where(eq(apiKeyTable.id, agent.actor.key.keyId))

    const deleted = okValue(await feed().list(team.viewer, request(team.workspace.slug)))
    expect(deleted.changes[0]?.actor.credential).toEqual({ kind: 'api_key', name: null, deleted: true })
  })

  it('names an MCP client by its name, or by its host when it has no name', async () => {
    const team = await createRecordTeam(database.db, 'feed-oauth-name')
    const records = testRecordService(database.db)
    const named = await oauthCaller(team, { clientName: 'Claude Code', clientHost: 'claude.ai' })
    const unnamed = await oauthCaller(team, { clientName: null, clientHost: 'claude.ai' })
    okValue(await records.create(named, team.workspace.slug, { ...testNote(team, { title: 'Named client note' }), ...PROVENANCE }))
    okValue(await records.create(unnamed, team.workspace.slug, { ...testNote(team, { title: 'Unnamed client note' }), ...PROVENANCE }))

    const page = okValue(await feed().list(team.viewer, request(team.workspace.slug, { agents: true })))
    const credentials = Object.fromEntries(page.changes.map((change) => [change.title, change.actor.credential]))

    expect(credentials).toEqual({
      'Named client note': { kind: 'oauth_grant', name: 'Claude Code', deleted: false },
      'Unnamed client note': { kind: 'oauth_grant', name: 'claude.ai', deleted: false },
    })
    expect(page.changes.every((change) => change.actor.kind === 'oauth_grant')).toBe(true)
  })

  it('leaves out the backfilled history the system wrote', async () => {
    const team = await createRecordTeam(database.db, 'feed-system')
    const records = testRecordService(database.db)
    const note = okValue(await records.create(team.editor, team.workspace.slug, testNote(team, { title: 'Backfilled note' })))
    const [original] = await database.db.select().from(recordRevision).where(eq(recordRevision.recordId, note.id))

    if (original === undefined) {
      throw new Error('The note has no revision to copy')
    }

    await database.db.insert(recordRevision).values({
      ...original,
      revision: 2,
      actorKind: 'system',
      actorAccountId: null,
      actorCredentialId: null,
      surface: 'migration',
      summary: null,
      sources: [],
      revertedFrom: null,
    })

    const page = okValue(await feed().list(team.viewer, request(team.workspace.slug, { recordType: TEST_NOTE_TYPE.name })))
    expect(page.changes.map((change) => [change.title, change.revision])).toEqual([['Backfilled note', 1]])
  })
})

describe('what each change did', () => {
  const COMPANY = 'com_01J8ZQ3R9V6X'
  const ADDRESS = 'https://au.kelpiecrm.com'

  it('names every kind of write that makes a revision, with or without a summary', async () => {
    const team = await createRecordTeam(database.db, 'feed-actions')
    const records = testRecordService(database.db)
    const client = createKelpieClient({ fetch: fakeKelpie({ records: { [`companies/${COMPANY}`]: { id: COMPANY, name: 'Acme Hosting' } } }).fetch, timeoutMs: 1_000 })
    okValue(await testKelpieService(database.db, client).connect(team.owner, team.workspace.slug, { baseUrl: ADDRESS, apiKey: 'kp_live_activity_key_1234' }))
    const references = testExternalRefService(database.db, testRecordTypes, records, client)
    const slug = team.workspace.slug

    const note = okValue(await records.create(team.editor, slug, testNote(team, { title: 'Busy note' })))
    const added = okValue(await references.add(team.editor, slug, note.id, { expectedRevision: 1, provider: 'kelpie', address: COMPANY, objectType: 'company' }))
    // The snapshot takes a new name with no revision, so the next edit must not read as a reference change.
    await database.db.update(externalRef).set({ displayName: 'Acme Hosting Renamed' }).where(eq(externalRef.id, added.ref.id))
    okValue(await records.update(team.editor, slug, note.id, { expectedRevision: 2, changes: { title: 'Busier note' } }))
    okValue(await references.remove(team.editor, slug, note.id, added.ref.id, { expectedRevision: 3 }))
    okValue(await records.archive(team.editor, slug, note.id, { expectedRevision: 4 }))
    okValue(await records.restore(team.editor, slug, note.id, { expectedRevision: 5 }))
    okValue(await records.revert(team.editor, slug, note.id, { expectedRevision: 6, toRevision: 1 }))

    const page = okValue(await feed().list(team.viewer, request(slug, { recordType: TEST_NOTE_TYPE.name })))

    expect(page.changes.map((change) => [change.revision, change.action])).toEqual([
      [7, 'reverted'],
      [6, 'restored'],
      [5, 'archived'],
      [4, 'external_ref_removed'],
      [3, 'updated'],
      [2, 'external_ref_added'],
      [1, 'created'],
    ])
  })

  it('marks a revision whose content a platform admin removed', async () => {
    const team = await createRecordTeam(database.db, 'feed-redacted')
    const records = testRecordService(database.db)
    const note = okValue(await records.create(team.editor, team.workspace.slug, testNote(team, { title: 'Sensitive title' })))
    okValue(await records.update(team.editor, team.workspace.slug, note.id, { expectedRevision: 1, changes: { title: 'Clean title' } }))
    const at = new Date()
    await database.db.execute(sql`select public.redact_record_revision(${note.id}, ${team.workspace.id}, 1, ${team.owner.actor.account.id}, ${at.toISOString()}::timestamptz)`)

    const page = okValue(await feed().list(team.viewer, request(team.workspace.slug, { recordType: TEST_NOTE_TYPE.name })))

    expect(page.changes.map((change) => [change.title, change.redactedAt])).toEqual([
      ['Clean title', null],
      ['Removed', at],
    ])
  })
})

describe('the cursor and the window', () => {
  it('reads back the position it was made from', () => {
    const position = { createdAt: '2026-12-01T10:00:00.123456Z', recordId: 'record-1', revision: 3 }

    expect(decodeActivityCursor(encodeActivityCursor(position))).toEqual(position)
  })

  it('refuses a cursor that names a date that does not exist', () => {
    const cursor = Buffer.from(JSON.stringify({ t: '2026-02-30T10:00:00.000000Z', r: 'record-1', v: 1 })).toString('base64url')

    expect(decodeActivityCursor(cursor)).toBeNull()
  })

  it('covers the last seven days when no dates are given', () => {
    const now = new Date('2026-12-05T12:00:00.000Z')

    expect(windowOf(null, null, now)).toEqual({ from: new Date(now.getTime() - ACTIVITY_WINDOW_DEFAULT_MS), to: now })
    expect(windowOf('2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', now)).toBeNull()
  })
})
