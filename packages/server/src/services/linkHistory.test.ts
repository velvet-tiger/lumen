import { createHash, randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { Caller } from '../actor.ts'
import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { recordLinkChange } from '../db/schema/index.ts'
import { testApiKeyService } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, recordCaller, steppingClock, testLinkService, testNote, testRecordService, testRecordTypes, TEST_EVENT_TYPE, TEST_NOTE_TYPE, TEST_PERSON_TYPE } from '../testing/records.ts'
import type { AccountRecordCaller, RecordTeam } from '../testing/records.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'
import type { TestWorkspace } from '../testing/workspaces.ts'
import { decodeLinkChangeCursor, encodeLinkChangeCursor } from './linkHistory.ts'
import type { LinkChangePage, LinkChangeView } from './linkHistory.ts'
import { createLinkService } from './links.ts'
import type { LinkOutcome } from './links.ts'
import { createRecordTypeRegistry } from '../records/recordTypes.ts'
import type { RecordView } from './records.ts'

/**
 * A record's link history (VEL-581, ADR-0018): who made or removed each link
 * from or to it, where from, why and from what, with the far end shown as
 * the Links panel shows it. Each leak check looks at the serialised answer,
 * so a restricted record's title or id cannot slip out through any field.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const links = () => testLinkService(database.db)
const records = () => testRecordService(database.db)

function refusalOf(outcome: LinkOutcome<unknown>): string | undefined {
  expect(outcome.kind).toBe('refused')
  return outcome.kind === 'refused' ? outcome.refusal : undefined
}

const SECRET_TITLE = 'Secret B title for link history'

/**
 * Team workspace A and workspace B. `crossEditor` edits A and views B.
 * `otherEditor` edits B and views A. The team's viewer is in A only.
 * `otherPerson` is a current Person in B, who owns B's note: an owner must be
 * in the record's own workspace (ADR-0031).
 */
interface HistoryWorld {
  readonly t: RecordTeam
  readonly other: TestWorkspace
  readonly otherOwner: AccountRecordCaller
  readonly crossEditor: AccountRecordCaller
  readonly otherEditor: AccountRecordCaller
  readonly otherPerson: RecordView
  readonly noteA: RecordView
  readonly secondA: RecordView
  readonly noteB: RecordView
}

async function historyWorld(label: string): Promise<HistoryWorld> {
  const t = await createRecordTeam(database.db, label)
  const other = await createTestWorkspace(database.db, `${label}-other`)
  const otherOwner = await recordCaller(database.db, `${label}-other-owner`)
  const crossEditor = await recordCaller(database.db, `${label}-cross`)
  const otherEditor = await recordCaller(database.db, `${label}-other-editor`)
  await addMembership(database.db, other.id, otherOwner.actor.account.id, 'owner')
  await addMembership(database.db, t.workspace.id, crossEditor.actor.account.id, 'editor')
  await addMembership(database.db, other.id, crossEditor.actor.account.id, 'viewer')
  await addMembership(database.db, other.id, otherEditor.actor.account.id, 'editor')
  await addMembership(database.db, t.workspace.id, otherEditor.actor.account.id, 'viewer')

  const noteA = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Note in A' })))
  const secondA = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Second note in A' })))
  const otherPerson = okValue(
    await records().create(otherOwner, other.slug, {
      type: 'person',
      title: 'Secret B person',
      slug: `person-${randomUUID()}`,
      status: 'current',
      body: '',
      fields: { role: 'Engineer' },
    }),
  )
  const noteB = okValue(await records().create(otherOwner, other.slug, testNote(t, { title: SECRET_TITLE, status: 'published', ownerId: otherPerson.id })))

  return { t, other, otherOwner, crossEditor, otherEditor, otherPerson, noteA, secondA, noteB }
}

/** An editor API key of the team's editor, acting on the MCP surface. */
async function editorKeyCaller(team: RecordTeam, name: string): Promise<Caller> {
  const created = okValue(await testApiKeyService(database.db).createMine(team.editor, { name, role: 'editor' }))

  return { actor: { kind: 'api_key', key: { keyId: created.key.id, accountId: team.editor.actor.account.id, role: 'editor' } }, surface: 'mcp' }
}

async function historyOf(caller: Caller, slug: string, recordId: string, input: { readonly cursor?: string; readonly limit?: number } = {}): Promise<LinkChangePage> {
  return okValue(await links().listChanges(caller, slug, recordId, input))
}

const PROVENANCE = { summary: 'Both notes cover the same backups', sources: ['https://example.com/backups', 'VEL-581'] }

describe('a record’s link history', () => {
  it('shows a link made and removed, newest first, on both records, with who, where from, why and from what', async () => {
    const w = await historyWorld('link-history-basic')
    const agent = await editorKeyCaller(w.t, 'Laptop agent')
    // A millisecond apart, so the order is set.
    const clocked = testLinkService(database.db, steppingClock())
    const made = okValue(await clocked.create(agent, w.t.workspace.slug, w.noteA.id, { targetId: w.secondA.id, kind: 'relates_to', ...PROVENANCE }))
    okValue(await clocked.remove(w.t.editor, w.t.workspace.slug, w.noteA.id, made.id ?? ''))

    const fromSource = await historyOf(w.t.viewer, w.t.workspace.slug, w.noteA.id)
    expect(fromSource.nextCursor).toBeNull()
    expect(fromSource.changes.map((change) => change.action)).toEqual(['deleted', 'created'])

    const far = {
      deleted: false,
      restricted: false,
      id: w.secondA.id,
      workspace: { id: w.t.workspace.id, slug: w.t.workspace.slug, name: w.t.workspace.name },
      type: 'test_note',
      title: 'Second note in A',
      status: 'draft',
      archived: false,
    }
    expect(fromSource.changes[1]).toEqual({
      id: expect.any(String),
      action: 'created',
      kind: 'relates_to',
      label: 'Relates to',
      direction: 'outgoing',
      createdAt: expect.any(Date),
      far,
      provenance: {
        actor: { kind: 'api_key', accountId: w.t.editor.actor.account.id, name: w.t.editor.actor.account.name, credential: { kind: 'api_key', name: 'Laptop agent', deleted: false } },
        surface: 'mcp',
        summary: PROVENANCE.summary,
        sources: PROVENANCE.sources,
      },
    })
    expect(fromSource.changes[0]).toMatchObject({
      action: 'deleted',
      provenance: { actor: { kind: 'account', name: w.t.editor.actor.account.name, credential: null }, surface: 'api', summary: null, sources: [] },
    })

    const fromTarget = await historyOf(w.t.viewer, w.t.workspace.slug, w.secondA.id)
    expect(fromTarget.changes.map((change) => [change.action, change.direction, change.label])).toEqual([
      ['deleted', 'incoming', 'Related from'],
      ['created', 'incoming', 'Related from'],
    ])
    // The source is visible here, so its provenance shows on the target too.
    expect(fromTarget.changes[1]?.provenance?.summary).toBe(PROVENANCE.summary)
    expect(fromTarget.changes[1]?.far).toMatchObject({ deleted: false, restricted: false, id: w.noteA.id, title: 'Note in A' })
  })

  it('shows a far end in an unreachable workspace as restricted, and hides provenance for a change from a restricted source', async () => {
    const w = await historyWorld('link-history-restricted')
    okValue(await links().create(w.crossEditor, w.t.workspace.slug, w.noteA.id, { targetId: w.noteB.id, kind: 'relates_to', summary: 'Out to B' }))
    okValue(await links().create(w.otherEditor, w.other.slug, w.noteB.id, { targetId: w.noteA.id, kind: 'relates_to', summary: 'Secret reason from B', sources: ['https://example.com/secret-b'] }))

    const page = await historyOf(w.t.viewer, w.t.workspace.slug, w.noteA.id)
    const json = JSON.stringify(page)

    for (const secret of [w.noteB.id, SECRET_TITLE, 'published', 'Secret reason from B', 'https://example.com/secret-b', w.otherEditor.actor.account.name]) {
      expect(json).not.toContain(secret)
    }

    const workspaceB = { id: w.other.id, slug: w.other.slug, name: w.other.name }
    const [incoming, outgoing] = page.changes
    // The id is the source's row too, so it is hidden with the provenance.
    expect(incoming).toMatchObject({ id: null, direction: 'incoming', label: 'Related from', provenance: null })
    expect(incoming?.far).toEqual({ deleted: false, restricted: true, workspace: workspaceB })
    // The record itself made the outgoing change, so its provenance shows.
    expect(outgoing).toMatchObject({ direction: 'outgoing', label: 'Relates to', provenance: { summary: 'Out to B' } })
    expect(outgoing?.far).toEqual({ deleted: false, restricted: true, workspace: workspaceB })

    // Someone who can see B sees both in full.
    const full = await historyOf(w.crossEditor, w.t.workspace.slug, w.noteA.id)
    expect(full.changes[0]).toMatchObject({ far: { restricted: false, title: SECRET_TITLE }, provenance: { summary: 'Secret reason from B' } })
  })

  it('shows a current Person in a workspace the caller cannot reach as a plain restricted far end, with no name', async () => {
    const w = await historyWorld('link-history-person')
    // The cross editor reaches B, so may link to its Person. The team's viewer cannot reach B.
    okValue(await links().create(w.crossEditor, w.t.workspace.slug, w.noteA.id, { targetId: w.otherPerson.id, kind: 'about' }))

    const page = await historyOf(w.t.viewer, w.t.workspace.slug, w.noteA.id)
    const json = JSON.stringify(page)
    expect(json).not.toContain(w.otherPerson.id)
    expect(json).not.toContain(w.otherPerson.title)
    expect(page.changes.map((change) => [change.label, change.far])).toEqual([
      ['About', { deleted: false, restricted: true, workspace: { id: w.other.id, slug: w.other.slug, name: w.other.name } }],
    ])
  })

  it('shows a hard-deleted far end as deleted to an editor, with the stored kind as its label and the delete’s own change, and leaves it out for a viewer', async () => {
    const w = await historyWorld('link-history-hard-delete')
    const admin = await recordCaller(database.db, 'link-history-hard-delete-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    // A millisecond apart, so the order is set.
    const clock = steppingClock()
    okValue(
      await testLinkService(database.db, clock).create(w.crossEditor, w.t.workspace.slug, w.noteA.id, { targetId: w.noteB.id, kind: 'relates_to', summary: 'Linked before the delete' }),
    )
    const clockedRecords = testRecordService(database.db, clock)
    okValue(await clockedRecords.archive(w.otherOwner, w.other.slug, w.noteB.id, { expectedRevision: 1 }))
    expect(await clockedRecords.hardDelete(admin, w.noteB.id, { expectedRevision: 2 })).toEqual({ kind: 'ok', value: null })

    // The team's editor is editor or owner in every workspace they reach.
    for (const editor of [w.t.editor]) {
      const page = await historyOf(editor, w.t.workspace.slug, w.noteA.id)
      expect(page.changes.map((change) => [change.action, change.label, change.far])).toEqual([
        ['deleted', 'relates_to', { deleted: true }],
        ['created', 'relates_to', { deleted: true }],
      ])
      // The delete's row says who deleted it, with no summary or sources. The source is the record itself, so both show.
      expect(page.changes[0]?.provenance).toMatchObject({ actor: { accountId: admin.actor.account.id }, summary: null, sources: [] })
      expect(page.changes[1]?.provenance?.summary).toBe('Linked before the delete')
    }

    // A deleted record keeps no status or workspace, so a viewer anywhere sees none of it: the viewer of A,
    // and the cross editor, who edits A but is a viewer in B, where the deleted note was.
    for (const viewerSomewhere of [w.t.viewer, w.crossEditor]) {
      expect(await historyOf(viewerSomewhere, w.t.workspace.slug, w.noteA.id)).toEqual({ changes: [], nextCursor: null })
    }
  })

  it('falls back to the stored kind when the registry no longer declares the pair', async () => {
    const w = await historyWorld('link-history-registry')
    okValue(await links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, { targetId: w.secondA.id, kind: 'relates_to' }))
    const withoutRelates = createRecordTypeRegistry([
      { ...TEST_NOTE_TYPE, links: TEST_NOTE_TYPE.links.filter((link) => link.kind !== 'relates_to') },
      TEST_PERSON_TYPE,
      TEST_EVENT_TYPE,
    ], testRecordTypes.providers)
    const later = createLinkService({ db: database.db, registry: withoutRelates, logger: silentLogger, now: () => new Date() })

    const page = okValue(await later.listChanges(w.t.viewer, w.t.workspace.slug, w.noteA.id))
    expect(page.changes.map((change) => [change.label, change.far.deleted ? null : change.far.restricted])).toEqual([['relates_to', false]])
  })

  it('pages newest first with a cursor, across changes made at the same time', async () => {
    const w = await historyWorld('link-history-paging')
    const at = new Date('2026-11-30T01:02:03.456Z')
    const fixedClock = createLinkService({ db: database.db, registry: testRecordTypes, logger: silentLogger, now: () => at })
    const targets = await Promise.all(
      ['One', 'Two', 'Three', 'Four'].map(async (title) => okValue(await records().create(w.t.editor, w.t.workspace.slug, testNote(w.t, { title })))),
    )

    for (const target of targets) {
      okValue(await fixedClock.create(w.t.editor, w.t.workspace.slug, w.noteA.id, { targetId: target.id, kind: 'relates_to' }))
    }

    const seen: LinkChangeView[] = []
    let cursor: string | null = null

    do {
      const page: LinkChangePage = await historyOf(w.t.viewer, w.t.workspace.slug, w.noteA.id, { limit: 3, ...(cursor === null ? {} : { cursor }) })
      seen.push(...page.changes)
      cursor = page.nextCursor
    } while (cursor !== null)

    expect(seen).toHaveLength(4)
    expect(new Set(seen.map((change) => change.id)).size).toBe(4)
    // Equal times fall back to the md5 of the id, newest-first order still holds.
    const tieKeys = seen.map((change) => createHash('md5').update(change.id ?? '').digest('hex'))
    expect(tieKeys).toEqual([...tieKeys].sort().reverse())
  })

  it('gives a cursor that names no row id, even when the page ends on a change shown without one', async () => {
    const w = await historyWorld('link-history-cursor-leak')
    // A millisecond apart: the outgoing change first, then the incoming one from B, which A's viewer sees without an id.
    const clocked = testLinkService(database.db, steppingClock())
    okValue(await clocked.create(w.t.editor, w.t.workspace.slug, w.noteA.id, { targetId: w.secondA.id, kind: 'relates_to' }))
    okValue(await clocked.create(w.otherEditor, w.other.slug, w.noteB.id, { targetId: w.noteA.id, kind: 'relates_to', summary: 'From B' }))
    const [hidden] = await database.db.select({ id: recordLinkChange.id }).from(recordLinkChange).where(eq(recordLinkChange.recordId, w.noteB.id))

    const first = await historyOf(w.t.viewer, w.t.workspace.slug, w.noteA.id, { limit: 1 })
    expect(first.changes).toMatchObject([{ id: null, provenance: null, direction: 'incoming' }])
    expect(first.nextCursor).not.toBeNull()
    expect(hidden?.id).toBeDefined()
    expect(first.nextCursor).not.toContain(hidden?.id)
    expect(JSON.stringify(first)).not.toContain(hidden?.id)

    const second = await historyOf(w.t.viewer, w.t.workspace.slug, w.noteA.id, { limit: 1, cursor: first.nextCursor ?? '' })
    expect(second.changes).toMatchObject([{ direction: 'outgoing', far: { id: w.secondA.id } }])
    expect(second.nextCursor).toBeNull()
  })

  it('refuses a cursor it did not make, and a limit out of range, as invalid_input', async () => {
    const w = await historyWorld('link-history-bad-input')

    for (const cursor of ['nope', `2026-02-31T00:00:00.000Z~${'0'.repeat(32)}`, `2026-11-30T01:02:03.456Z~${'x'.repeat(32)}`, `2026-11-30T01:02:03.456Z~${randomUUID()}`]) {
      expect(refusalOf(await links().listChanges(w.t.viewer, w.t.workspace.slug, w.noteA.id, { cursor }))).toBe('invalid_input')
    }

    for (const limit of [0, 101, 1.5]) {
      expect(refusalOf(await links().listChanges(w.t.viewer, w.t.workspace.slug, w.noteA.id, { limit }))).toBe('invalid_input')
    }
  })

  it('answers not_found for a workspace or record the caller cannot reach, as for one that does not exist', async () => {
    const w = await historyWorld('link-history-not-found')

    expect(refusalOf(await links().listChanges(w.t.viewer, w.other.slug, w.noteB.id))).toBe('not_found')
    expect(refusalOf(await links().listChanges(w.t.viewer, w.t.workspace.slug, w.noteB.id))).toBe('not_found')
    expect(refusalOf(await links().listChanges(w.t.viewer, 'no-such-workspace', w.noteA.id))).toBe('not_found')
    expect(refusalOf(await links().listChanges(w.t.viewer, w.t.workspace.slug, randomUUID()))).toBe('not_found')
    expect(refusalOf(await links().listChanges(w.t.viewer, w.t.workspace.slug, 'a\u0000b'))).toBe('not_found')
  })
})

describe('link change cursors', () => {
  it('decodes only what it encodes', () => {
    const position = { createdAt: new Date('2026-11-30T01:02:03.456Z'), tieKey: createHash('md5').update(randomUUID()).digest('hex') }

    expect(decodeLinkChangeCursor(encodeLinkChangeCursor(position))).toEqual(position)
    expect(decodeLinkChangeCursor('')).toBeNull()
    expect(decodeLinkChangeCursor(`2026-11-30T01:02:03Z~${position.tieKey}`)).toBeNull()
    expect(decodeLinkChangeCursor(`2026-11-30T01:02:03.456Z~${position.tieKey}~extra`)).toBeNull()
    expect(decodeLinkChangeCursor(`2026-11-30T01:02:03.456Z~${position.tieKey.toUpperCase()}`)).toBeNull()
  })
})
