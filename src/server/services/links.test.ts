import { randomUUID } from 'node:crypto'

import { and, eq, or, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { record, recordLink, workspaceMember } from '../db/schema/index.ts'
import { auditEntriesAbout, auditEntriesIn, failAuditEntriesIn } from '../testing/audit.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordingLogger } from '../testing/logger.ts'
import {
  createRecordTeam,
  okValue,
  recordCaller,
  startTransactionOnOwnConnection,
  testLinkService,
  testNote,
  testRecordService,
  testRecordTypes,
  waitUntilWaitingOnLock,
  withStepBeforeTransaction,
  withTransactionSteps,
} from '../testing/records.ts'
import type { BlockedTransaction, RecordTeam } from '../testing/records.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'
import type { TestWorkspace } from '../testing/workspaces.ts'
import { createLinkService, LINK_TARGETS_MAX, OWNED_BY_LABEL, OWNS_LABEL } from './links.ts'
import type { LinkOutcome, LinkView, RecordLinks } from './links.ts'
import type { RecordView } from './records.ts'
import type { AccountRecordCaller } from '../testing/records.ts'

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

/**
 * Team workspace A, with the team's notes, and workspace B, which only
 * `otherOwner` and `crossEditor` are in. `crossEditor` is an editor in A and
 * a viewer in B. The team's viewer is in A only, so B is out of their reach.
 */
interface LinkWorld {
  readonly t: RecordTeam
  readonly other: TestWorkspace
  readonly otherOwner: AccountRecordCaller
  readonly crossEditor: AccountRecordCaller
  readonly noteA: RecordView
  readonly secondA: RecordView
  /** In B. Its title, topic and status are what must never leak. */
  readonly noteB: RecordView
}

const SECRET_TITLE = 'Secret B title'
const SECRET_TOPIC = 'secret-topic'

async function linkWorld(label: string): Promise<LinkWorld> {
  const t = await createRecordTeam(database.db, label)
  const other = await createTestWorkspace(database.db, `${label}-other`)
  const otherOwner = await recordCaller(database.db, `${label}-other-owner`)
  const crossEditor = await recordCaller(database.db, `${label}-cross`)
  await addMembership(database.db, other.id, otherOwner.actor.account.id, 'owner')
  await addMembership(database.db, t.workspace.id, crossEditor.actor.account.id, 'editor')
  await addMembership(database.db, other.id, crossEditor.actor.account.id, 'viewer')

  const noteA = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Note in A' })))
  const secondA = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Second note in A' })))
  const noteB = okValue(
    await records().create(otherOwner, other.slug, testNote(t, { title: SECRET_TITLE, status: 'published', fields: { topic: SECRET_TOPIC } })),
  )

  return { t, other, otherOwner, crossEditor, noteA, secondA, noteB }
}

function stored(list: readonly LinkView[]): readonly LinkView[] {
  return list.filter((link) => !link.derived)
}

async function linkRows(recordId: string) {
  return database.db
    .select()
    .from(recordLink)
    .where(or(eq(recordLink.sourceId, recordId), eq(recordLink.targetId, recordId)))
}

function membershipOf(caller: AccountRecordCaller, workspaceId: string) {
  return and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.userId, caller.actor.account.id))
}

describe('making, reading and removing links', () => {
  it('shows a link on both records, each with its own label, and removes it with an audit entry each way', async () => {
    const w = await linkWorld('links-basic')
    const created = okValue(
      await links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, { targetId: w.secondA.id, kind: 'relates_to', note: '  Same backups  ' }),
    )

    expect(created).toMatchObject({
      derived: false,
      kind: 'relates_to',
      label: 'Relates to',
      direction: 'outgoing',
      note: 'Same backups',
      far: { restricted: false, id: w.secondA.id, type: 'test_note', title: 'Second note in A', status: 'draft', archived: false },
    })

    const fromSource = okValue(await links().listForRecord(w.t.viewer, w.t.workspace.slug, w.noteA.id))
    expect(stored(fromSource.outgoing)).toEqual([created])
    expect(fromSource.incoming).toEqual([])

    const fromTarget = okValue(await links().listForRecord(w.t.viewer, w.t.workspace.slug, w.secondA.id))
    expect(stored(fromTarget.incoming)).toEqual([
      { ...created, label: 'Related from', direction: 'incoming', far: { ...created.far, id: w.noteA.id, title: 'Note in A' } },
    ])

    const linkId = created.id ?? ''
    expect(await links().remove(w.t.editor, w.t.workspace.slug, w.noteA.id, linkId)).toEqual({ kind: 'ok', value: null })
    expect(await linkRows(w.noteA.id)).toEqual([])
    expect(refusalOf(await links().remove(w.t.editor, w.t.workspace.slug, w.noteA.id, linkId))).toBe('not_found')

    const entries = await auditEntriesAbout(database.db, linkId)
    expect(entries.map((entry) => entry.action)).toEqual(['link.created', 'link.deleted'])

    for (const entry of entries) {
      expect(entry).toMatchObject({
        targetType: 'record_link',
        workspaceId: w.t.workspace.id,
        actorAccountId: w.t.editor.actor.account.id,
        details: { kind: 'relates_to', sourceId: w.noteA.id, targetId: w.secondA.id },
      })
      expect(JSON.stringify(entry.details)).not.toContain('Same backups')
    }
  })

  it('changes neither record’s revision', async () => {
    const w = await linkWorld('links-revision')
    okValue(await links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, { targetId: w.secondA.id, kind: 'relates_to' }))

    expect(okValue(await records().get(w.t.viewer, w.t.workspace.slug, w.noteA.id)).revision).toBe(1)
    expect(okValue(await records().get(w.t.viewer, w.t.workspace.slug, w.secondA.id)).revision).toBe(1)
  })

  it('logs ids and the kind only: never a title, the note or an email address', async () => {
    const w = await linkWorld('links-log')
    const { logger, lines } = createRecordingLogger()
    const logged = createLinkService({ db: database.db, registry: testRecordTypes, logger, now: () => new Date() })

    const created = okValue(await logged.create(w.t.editor, w.t.workspace.slug, w.noteA.id, { targetId: w.secondA.id, kind: 'relates_to', note: 'A noted thing' }))
    okValue(await logged.remove(w.t.editor, w.t.workspace.slug, w.noteA.id, created.id ?? ''))
    const linkLines = lines.filter((line) => line.includes('links: '))

    expect(linkLines).toHaveLength(2)

    for (const line of linkLines) {
      expect(line).toContain(created.id ?? '')
      expect(line).not.toContain('Note in A')
      expect(line).not.toContain('A noted thing')
      expect(line).not.toContain(w.t.editor.actor.account.email)
    }
  })

  it('commits nothing when its audit entry fails', async () => {
    const w = await linkWorld('links-audit-fails')
    const restore = await failAuditEntriesIn(database.db, w.t.workspace.id)

    try {
      await expect(links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, { targetId: w.secondA.id, kind: 'relates_to' })).rejects.toThrow()
    } finally {
      await restore()
    }

    expect(await linkRows(w.noteA.id)).toEqual([])
  })
})

describe('links across workspaces', () => {
  it('lets an editor of the source link to a record in a workspace where they are only a viewer', async () => {
    const w = await linkWorld('links-cross')
    const created = okValue(await links().create(w.crossEditor, w.t.workspace.slug, w.noteA.id, { targetId: w.noteB.id, kind: 'relates_to' }))

    expect(created.far).toMatchObject({ restricted: false, id: w.noteB.id, workspace: { id: w.other.id, slug: w.other.slug, name: w.other.name } })

    // The far end shows the link too, to someone who can see it.
    const fromB = okValue(await links().listForRecord(w.crossEditor, w.other.slug, w.noteB.id))
    expect(stored(fromB.incoming)).toMatchObject([{ id: created.id, label: 'Related from', far: { restricted: false, id: w.noteA.id } }])
  })

  it('refuses a viewer of the source, and answers not_found for a target the caller cannot reach, as for one that does not exist', async () => {
    const w = await linkWorld('links-cross-refused')

    expect(refusalOf(await links().create(w.t.viewer, w.t.workspace.slug, w.noteA.id, { targetId: w.secondA.id, kind: 'relates_to' }))).toBe('forbidden')

    const unreachable = await links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, { targetId: w.noteB.id, kind: 'relates_to' })
    const missing = await links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, { targetId: randomUUID(), kind: 'relates_to' })
    expect(unreachable).toEqual(missing)
    expect(refusalOf(unreachable)).toBe('not_found')
    expect(await linkRows(w.noteB.id)).toEqual([])
  })

  it('answers not_found for an unreachable target of a type the kind does not allow', async () => {
    const w = await linkWorld('links-unreachable-kind')

    // `about` goes to a Person, so for a reachable note this would be unknown_link_kind.
    expect(refusalOf(await links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, { targetId: w.noteB.id, kind: 'about' }))).toBe('not_found')
  })

  it('answers not_found for an unreachable target that is archived', async () => {
    const w = await linkWorld('links-unreachable-archived')
    okValue(await records().archive(w.otherOwner, w.other.slug, w.noteB.id, { expectedRevision: 1 }))

    // For a reachable target this would be archived.
    expect(refusalOf(await links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, { targetId: w.noteB.id, kind: 'relates_to' }))).toBe('not_found')
    expect(await linkRows(w.noteB.id)).toEqual([])
  })
})

describe('refusing a link', () => {
  it('refuses a kind the source type does not declare for the target type, a repeat and a self-link', async () => {
    const w = await linkWorld('links-refusals')
    const create = (input: Parameters<ReturnType<typeof links>['create']>[3]) => links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, input)

    // `about` goes to a Person, not to a note.
    expect(refusalOf(await create({ targetId: w.secondA.id, kind: 'about' }))).toBe('unknown_link_kind')
    expect(refusalOf(await create({ targetId: w.secondA.id, kind: 'no_such_kind' }))).toBe('unknown_link_kind')
    expect(refusalOf(await create({ targetId: w.noteA.id, kind: 'relates_to' }))).toBe('self_link')

    okValue(await create({ targetId: w.secondA.id, kind: 'relates_to' }))
    expect(refusalOf(await create({ targetId: w.secondA.id, kind: 'relates_to' }))).toBe('link_exists')

    // The other way is a different link.
    okValue(await links().create(w.t.editor, w.t.workspace.slug, w.secondA.id, { targetId: w.noteA.id, kind: 'relates_to' }))
  })

  it('lets exactly one of two identical creates through', async () => {
    const w = await linkWorld('links-race-repeat')
    const input = { targetId: w.secondA.id, kind: 'relates_to' }
    const racing = await Promise.all([
      links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, input),
      links().create(w.t.owner, w.t.workspace.slug, w.noteA.id, input),
    ])

    expect(racing.map((outcome) => outcome.kind).sort()).toEqual(['ok', 'refused'])
    expect(racing.find((outcome) => outcome.kind === 'refused')).toMatchObject({ refusal: 'link_exists' })
  })

  it('refuses a malformed input, a long note and text Postgres would refuse', async () => {
    const w = await linkWorld('links-input')
    const create = (input: unknown) =>
      links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, input as Parameters<ReturnType<typeof links>['create']>[3])

    expect(refusalOf(await create({ targetId: w.secondA.id, kind: 'relates_to', colour: 'red' }))).toBe('invalid_input')
    expect(refusalOf(await create({ targetId: w.secondA.id, kind: 'relates_to', note: 'n'.repeat(501) }))).toBe('invalid_input')
    expect(refusalOf(await create({ targetId: w.secondA.id, kind: 'relates\u0000to' }))).toBe('invalid_input')
    expect(refusalOf(await create({ targetId: '', kind: 'relates_to' }))).toBe('invalid_input')

    // A blank note is no note.
    expect(okValue(await create({ targetId: w.secondA.id, kind: 'relates_to', note: '   ' })).note).toBeNull()
  })

  it('answers not_found for an unknown record, workspace or link, and refuses a viewer removing a link', async () => {
    const w = await linkWorld('links-not-found')
    const input = { targetId: w.secondA.id, kind: 'relates_to' }

    expect(refusalOf(await links().create(w.t.editor, w.t.workspace.slug, randomUUID(), input))).toBe('not_found')
    expect(refusalOf(await links().create(w.t.editor, w.other.slug, w.noteA.id, input))).toBe('not_found')
    expect(refusalOf(await links().listForRecord(w.t.editor, w.other.slug, w.noteB.id))).toBe('not_found')

    const created = okValue(await links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, input))
    expect(refusalOf(await links().remove(w.t.viewer, w.t.workspace.slug, w.noteA.id, created.id ?? ''))).toBe('forbidden')
    // A link belongs to its source: it cannot be removed through the target.
    expect(refusalOf(await links().remove(w.t.editor, w.t.workspace.slug, w.secondA.id, created.id ?? ''))).toBe('not_found')
    expect(refusalOf(await links().remove(w.t.editor, w.t.workspace.slug, w.noteA.id, randomUUID()))).toBe('not_found')
    expect(await linkRows(w.noteA.id)).toHaveLength(1)
  })

  it('refuses a link from or to an archived record, and removing a link from an archived record', async () => {
    const w = await linkWorld('links-archived')
    const input = { targetId: w.secondA.id, kind: 'relates_to' }
    const created = okValue(await links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, input))
    okValue(await links().remove(w.t.editor, w.t.workspace.slug, w.noteA.id, created.id ?? ''))

    okValue(await records().archive(w.t.editor, w.t.workspace.slug, w.secondA.id, { expectedRevision: 1 }))
    expect(refusalOf(await links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, input))).toBe('archived')
    // From an archived source.
    expect(refusalOf(await links().create(w.t.editor, w.t.workspace.slug, w.secondA.id, { targetId: w.noteA.id, kind: 'relates_to' }))).toBe('archived')

    okValue(await links().create(w.crossEditor, w.t.workspace.slug, w.noteA.id, { targetId: w.noteB.id, kind: 'relates_to' }))
    okValue(await records().archive(w.t.editor, w.t.workspace.slug, w.noteA.id, { expectedRevision: 1 }))
    expect(refusalOf(await links().create(w.crossEditor, w.t.workspace.slug, w.noteA.id, { targetId: w.noteB.id, kind: 'relates_to' }))).toBe('archived')

    const kept = stored(okValue(await links().listForRecord(w.crossEditor, w.t.workspace.slug, w.noteA.id)).outgoing)
    expect(kept[0]?.far).toMatchObject({ id: w.noteB.id })
    expect(kept).toHaveLength(1)
    expect(refusalOf(await links().remove(w.crossEditor, w.t.workspace.slug, w.noteA.id, kept[0]?.id ?? ''))).toBe('archived')
  })
})

describe('removing a link to an archived target', () => {
  it('answers archived, and keeps the link, when the caller can see the target', async () => {
    const w = await linkWorld('links-remove-archived-target')
    const created = okValue(await links().create(w.crossEditor, w.t.workspace.slug, w.noteA.id, { targetId: w.noteB.id, kind: 'relates_to' }))
    okValue(await records().archive(w.otherOwner, w.other.slug, w.noteB.id, { expectedRevision: 1 }))

    expect(refusalOf(await links().remove(w.crossEditor, w.t.workspace.slug, w.noteA.id, created.id ?? ''))).toBe('archived')
    expect(await linkRows(w.noteA.id)).toHaveLength(1)
  })

  it('goes ahead when the caller cannot see the target, so the refusal never tells them it is archived', async () => {
    const w = await linkWorld('links-remove-restricted-archived')
    const created = okValue(await links().create(w.crossEditor, w.t.workspace.slug, w.noteA.id, { targetId: w.noteB.id, kind: 'relates_to' }))
    okValue(await records().archive(w.otherOwner, w.other.slug, w.noteB.id, { expectedRevision: 1 }))

    // The team's editor edits A and cannot reach B.
    expect(await links().remove(w.t.editor, w.t.workspace.slug, w.noteA.id, created.id ?? '')).toEqual({ kind: 'ok', value: null })
    expect(await linkRows(w.noteA.id)).toEqual([])
  })

  it('answers archived for a target archived in the gap before the removal, and keeps the link', async () => {
    const w = await linkWorld('links-remove-archived-gap')
    const created = okValue(await links().create(w.crossEditor, w.t.workspace.slug, w.noteA.id, { targetId: w.noteB.id, kind: 'relates_to' }))
    const archive = async () => {
      okValue(await records().archive(w.otherOwner, w.other.slug, w.noteB.id, { expectedRevision: 1 }))
    }

    const outcome = await testLinkService(withStepBeforeTransaction(database.db, archive)).remove(w.crossEditor, w.t.workspace.slug, w.noteA.id, created.id ?? '')
    expect(refusalOf(outcome)).toBe('archived')
    expect(await linkRows(w.noteA.id)).toHaveLength(1)
  })
})

describe('a change between the checks and the write', () => {
  it('answers forbidden for a caller demoted in the source workspace, and writes nothing', async () => {
    const w = await linkWorld('links-demoted')
    const demote = async () => {
      await database.db.update(workspaceMember).set({ role: 'viewer' }).where(membershipOf(w.t.editor, w.t.workspace.id))
    }

    const outcome = await testLinkService(withStepBeforeTransaction(database.db, demote)).create(w.t.editor, w.t.workspace.slug, w.noteA.id, {
      targetId: w.secondA.id,
      kind: 'relates_to',
    })

    expect(refusalOf(outcome)).toBe('forbidden')
    expect(await linkRows(w.noteA.id)).toEqual([])
  })

  it('answers not_found for a caller removed from the target’s workspace, and writes nothing', async () => {
    const w = await linkWorld('links-target-removed')
    const remove = async () => {
      await database.db.delete(workspaceMember).where(membershipOf(w.crossEditor, w.other.id))
    }

    const outcome = await testLinkService(withStepBeforeTransaction(database.db, remove)).create(w.crossEditor, w.t.workspace.slug, w.noteA.id, {
      targetId: w.noteB.id,
      kind: 'relates_to',
    })

    expect(refusalOf(outcome)).toBe('not_found')
    expect(await linkRows(w.noteB.id)).toEqual([])
  })

  it('answers archived for a target archived in the gap, and writes nothing', async () => {
    const w = await linkWorld('links-target-archived')
    const archive = async () => {
      okValue(await records().archive(w.otherOwner, w.other.slug, w.noteB.id, { expectedRevision: 1 }))
    }

    const outcome = await testLinkService(withStepBeforeTransaction(database.db, archive)).create(w.crossEditor, w.t.workspace.slug, w.noteA.id, {
      targetId: w.noteB.id,
      kind: 'relates_to',
    })

    expect(refusalOf(outcome)).toBe('archived')
    expect(await linkRows(w.noteB.id)).toEqual([])
  })

  it('makes an archive of the target and a removal of the caller wait until a link that has checked them commits', async () => {
    const w = await linkWorld('links-lock-held')
    const waiting: BlockedTransaction[] = []

    const archiveAndRemoveWhileOpen = async () => {
      const archive = await startTransactionOnOwnConnection(database.db, (tx) =>
        tx.update(record).set({ archivedAt: new Date(), revision: 2 }).where(eq(record.id, w.noteB.id)),
      )
      const removal = await startTransactionOnOwnConnection(database.db, (tx) => tx.delete(workspaceMember).where(membershipOf(w.crossEditor, w.other.id)))
      waiting.push(archive, removal)
      await waitUntilWaitingOnLock(database.db, archive.pid)
      await waitUntilWaitingOnLock(database.db, removal.pid)
      expect(archive.finished()).toBe(false)
      expect(removal.finished()).toBe(false)
    }

    const outcome = await testLinkService(withTransactionSteps(database.db, { beforeCommit: archiveAndRemoveWhileOpen })).create(
      w.crossEditor,
      w.t.workspace.slug,
      w.noteA.id,
      { targetId: w.noteB.id, kind: 'relates_to' },
    )

    expect(outcome.kind).toBe('ok')
    await Promise.all(waiting.map((blocked) => blocked.done))
    expect(await linkRows(w.noteB.id)).toHaveLength(1)
  })
})

describe('archiving and deleting a linked record', () => {
  it('keeps the links of an archived record, marked as archived to those who can see it', async () => {
    const w = await linkWorld('links-archive-keeps')
    okValue(await links().create(w.crossEditor, w.t.workspace.slug, w.noteA.id, { targetId: w.noteB.id, kind: 'relates_to' }))
    okValue(await records().archive(w.otherOwner, w.other.slug, w.noteB.id, { expectedRevision: 1 }))

    const seen = stored(okValue(await links().listForRecord(w.crossEditor, w.t.workspace.slug, w.noteA.id)).outgoing)
    expect(seen).toMatchObject([{ far: { restricted: false, id: w.noteB.id, archived: true } }])

    // Someone who cannot see B still sees the link, with nothing about the far end, not even that it is archived.
    const restricted = stored(okValue(await links().listForRecord(w.t.viewer, w.t.workspace.slug, w.noteA.id)).outgoing)
    expect(restricted.map((link) => link.far)).toEqual([{ restricted: true, workspace: { id: w.other.id, slug: w.other.slug, name: w.other.name }, personName: null }])
  })

  it('removes a hard-deleted record’s links, both ways, and counts them in the audit entry', async () => {
    const w = await linkWorld('links-hard-delete')
    const admin = await recordCaller(database.db, 'links-hard-delete-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    // A Person in the person directory is a target only for someone who can see the person directory.
    await addMembership(database.db, w.t.directory.id, w.otherOwner.actor.account.id, 'viewer')
    okValue(await links().create(w.crossEditor, w.t.workspace.slug, w.noteA.id, { targetId: w.noteB.id, kind: 'relates_to' }))
    okValue(await links().create(w.otherOwner, w.other.slug, w.noteB.id, { targetId: w.t.person.id, kind: 'about' }))
    okValue(await records().archive(w.otherOwner, w.other.slug, w.noteB.id, { expectedRevision: 1 }))

    expect(await records().hardDelete(admin, w.noteB.id, { expectedRevision: 2 })).toEqual({ kind: 'ok', value: null })
    expect(await linkRows(w.noteB.id)).toEqual([])
    expect(stored(okValue(await links().listForRecord(w.t.editor, w.t.workspace.slug, w.noteA.id)).outgoing)).toEqual([])

    const deleted = (await auditEntriesAbout(database.db, w.noteB.id)).find((entry) => entry.action === 'record.deleted')
    expect(deleted?.details).toEqual({ type: 'test_note', revision: 2, links: 2 })
  })

  it('makes a link insert that starts during a hard delete wait, then fail on the deleted target', async () => {
    const w = await linkWorld('links-hard-delete-lock')
    const admin = await recordCaller(database.db, 'links-hard-delete-lock-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    okValue(await links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, { targetId: w.secondA.id, kind: 'relates_to' }))
    okValue(await records().archive(w.t.editor, w.t.workspace.slug, w.secondA.id, { expectedRevision: 1 }))
    const inserts: BlockedTransaction[] = []

    // Runs inside the delete's transaction, after it has locked and counted, before it commits.
    const insertWhileOpen = async () => {
      const insert = await startTransactionOnOwnConnection(database.db, (tx) =>
        tx.insert(recordLink).values({ id: randomUUID(), workspaceId: w.t.workspace.id, sourceId: w.noteA.id, targetId: w.secondA.id, kind: 'about' }),
      )
      inserts.push(insert)
      await waitUntilWaitingOnLock(database.db, insert.pid)
      expect(insert.finished()).toBe(false)
    }

    const outcome = await testRecordService(withTransactionSteps(database.db, { beforeCommit: insertWhileOpen })).hardDelete(admin, w.secondA.id, { expectedRevision: 2 })

    expect(outcome).toEqual({ kind: 'ok', value: null })
    // The insert waited for the delete, then found its target gone.
    await expect(inserts[0]?.done).rejects.toThrow()
    const deleted = (await auditEntriesAbout(database.db, w.secondA.id)).find((entry) => entry.action === 'record.deleted')
    expect(deleted?.details).toMatchObject({ links: 1 })
    expect(await linkRows(w.secondA.id)).toEqual([])
  })

  it('counts a link removed while the delete waits for its lock, so the count matches what the delete removed', async () => {
    const w = await linkWorld('links-hard-delete-count-race')
    const admin = await recordCaller(database.db, 'links-hard-delete-count-race-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    const link = okValue(await links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, { targetId: w.secondA.id, kind: 'relates_to' }))
    okValue(await records().archive(w.t.editor, w.t.workspace.slug, w.secondA.id, { expectedRevision: 1 }))

    // A removal of the incoming link, as removeLink makes it: share-lock the target, delete the link, hold the commit.
    let release: () => void = () => undefined
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    let announceLocked: () => void = () => undefined
    const locked = new Promise<void>((resolve) => {
      announceLocked = resolve
    })
    const removal = await startTransactionOnOwnConnection(database.db, async (tx) => {
      await tx.select({ id: record.id }).from(record).where(eq(record.id, w.secondA.id)).for('share')
      await tx.delete(recordLink).where(eq(recordLink.id, link.id ?? ''))
      announceLocked()
      await released
    })
    await locked

    const deletion = records().hardDelete(admin, w.secondA.id, { expectedRevision: 2 })

    try {
      // The delete must be blocked by the removal before the removal commits. Polls, with a bound.
      const deadline = Date.now() + 5_000
      let blocked = false

      while (!blocked && Date.now() < deadline) {
        const rows = await database.db.execute(
          sql`select count(*)::int as waiting from pg_stat_activity where wait_event_type = 'Lock' and ${removal.pid} = any(pg_blocking_pids(pid))`,
        )
        blocked = z.object({ waiting: z.number() }).parse(rows[0]).waiting > 0

        if (!blocked) {
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
      }

      expect(blocked).toBe(true)
    } finally {
      release()
      await removal.done
    }

    expect(await deletion).toEqual({ kind: 'ok', value: null })
    // With the lock, the delete counts after the removal commits. Without it, it would count the removed link.
    const deleted = (await auditEntriesAbout(database.db, w.secondA.id)).find((entry) => entry.action === 'record.deleted')
    expect(deleted?.details).toMatchObject({ links: 0 })
  })

  it('counts no links for a record with none', async () => {
    const w = await linkWorld('links-hard-delete-none')
    const admin = await recordCaller(database.db, 'links-hard-delete-none-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    okValue(await records().archive(w.t.editor, w.t.workspace.slug, w.secondA.id, { expectedRevision: 1 }))
    expect(await records().hardDelete(admin, w.secondA.id, { expectedRevision: 2 })).toEqual({ kind: 'ok', value: null })

    const entries = await auditEntriesIn(database.db, w.t.workspace.id)
    expect(entries.find((entry) => entry.action === 'record.deleted' && entry.targetId === w.secondA.id)?.details).toMatchObject({ links: 0 })
  })
})

describe('owner links', () => {
  it('shows a record’s owner as a derived owned_by link, and a Person’s records as derived links back', async () => {
    const w = await linkWorld('links-owner')
    // A viewer of the person directory who is also in A sees the owner by name.
    await addMembership(database.db, w.t.directory.id, w.t.editor.actor.account.id, 'viewer')

    const fromNote = okValue(await links().listForRecord(w.t.editor, w.t.workspace.slug, w.noteA.id))
    expect(fromNote.outgoing[0]).toEqual({
      id: null,
      derived: true,
      kind: 'owned_by',
      label: OWNED_BY_LABEL,
      direction: 'outgoing',
      note: null,
      far: {
        restricted: false,
        id: w.t.person.id,
        workspace: { id: w.t.directory.id, slug: w.t.directory.slug, name: w.t.directory.name },
        type: 'person',
        title: 'Alex Example',
        status: 'current',
        archived: false,
      },
    })

    const fromPerson = okValue(await links().listForRecord(w.t.editor, w.t.directory.slug, w.t.person.id))
    const owns = fromPerson.incoming.filter((link) => link.derived)
    expect(owns.every((link) => link.label === OWNS_LABEL && link.id === null)).toBe(true)
    // The editor sees A's notes by title, and B's note as restricted.
    expect(owns.map((link) => (link.far.restricted ? `restricted in ${link.far.workspace.slug}` : link.far.title)).sort()).toEqual(
      ['Note in A', 'Second note in A', `restricted in ${w.other.slug}`].sort(),
    )
  })

  it('shows an archived owner by name and marked archived, to those who can see them', async () => {
    const w = await linkWorld('links-archived-owner')
    okValue(await records().archive(w.t.directoryOwner, w.t.directory.slug, w.t.person.id, { expectedRevision: 1 }))
    await addMembership(database.db, w.t.directory.id, w.t.editor.actor.account.id, 'viewer')

    expect(okValue(await links().listForRecord(w.t.editor, w.t.workspace.slug, w.noteA.id)).outgoing[0]?.far).toMatchObject({
      restricted: false,
      title: 'Alex Example',
      archived: true,
    })
  })
})

describe('a far end the caller cannot see', () => {
  /** The links, as a string, the way any surface would serialise them. */
  async function serialisedLinks(w: LinkWorld, recordId: string): Promise<{ readonly json: string; readonly value: RecordLinks }> {
    const value = okValue(await links().listForRecord(w.t.viewer, w.t.workspace.slug, recordId))

    return { json: JSON.stringify(value), value }
  }

  async function withLinksBothWays(label: string): Promise<LinkWorld & { readonly incomingId: string }> {
    const w = await linkWorld(label)
    // B to A, written by someone who edits B and can see A.
    const otherEditor = await recordCaller(database.db, `${label}-other-editor`)
    await addMembership(database.db, w.other.id, otherEditor.actor.account.id, 'editor')
    await addMembership(database.db, w.t.workspace.id, otherEditor.actor.account.id, 'viewer')

    okValue(await links().create(w.crossEditor, w.t.workspace.slug, w.noteA.id, { targetId: w.noteB.id, kind: 'relates_to', note: 'Visible note on A' }))
    const incoming = okValue(await links().create(otherEditor, w.other.slug, w.noteB.id, { targetId: w.noteA.id, kind: 'relates_to', note: 'Secret note on B' }))
    return { ...w, incomingId: incoming.id ?? '' }
  }

  it('never leaks its id, type, title, status, fields, archive state or the note of a restricted source, and names only a current Person', async () => {
    const w = await withLinksBothWays('links-leak')
    okValue(await records().archive(w.otherOwner, w.other.slug, w.noteB.id, { expectedRevision: 1 }))
    const { json, value } = await serialisedLinks(w, w.noteA.id)

    for (const secret of [w.noteB.id, w.incomingId, SECRET_TITLE, SECRET_TOPIC, 'published', 'Secret note on B', w.t.person.id]) {
      expect(json).not.toContain(secret)
    }

    const ends = [...value.outgoing, ...value.incoming].map((link) => link.far)
    // The owner (in the person directory), the outgoing link and the incoming link: all three are restricted.
    expect(ends).toHaveLength(3)

    for (const far of ends) {
      expect(Object.keys(far).sort()).toEqual(['personName', 'restricted', 'workspace'])
    }

    // The owner is a current Person, so every member sees their name (decision 22). The notes are not Persons.
    expect(ends.map((far) => (far.restricted ? far.personName : 'visible'))).toEqual([w.t.person.title, null, null])

    // A link from a restricted source has no id: the caller cannot act on it.
    expect(stored(value.incoming)).toMatchObject([{ id: null, note: null, far: { restricted: true, workspace: { id: w.other.id } } }])
    // The source's own note and id are the source's to show.
    expect(stored(value.outgoing)).toMatchObject([{ id: expect.any(String), note: 'Visible note on A' }])
  })

  it('does not name an archived Person to someone outside the person directory, as owner candidates leave them out', async () => {
    const w = await linkWorld('links-leak-archived-person')
    okValue(await records().archive(w.t.directoryOwner, w.t.directory.slug, w.t.person.id, { expectedRevision: w.t.person.revision }))
    const { json, value } = await serialisedLinks(w, w.noteA.id)

    expect(json).not.toContain(w.t.person.title)
    expect(json).not.toContain(w.t.person.id)
    expect(value.outgoing.map((link) => link.far)).toEqual([
      { restricted: true, workspace: { id: w.t.directory.id, slug: w.t.directory.slug, name: w.t.directory.name }, personName: null },
    ])
  })

  it('names only Persons: another record in the person directory stays a plain restricted record', async () => {
    const w = await linkWorld('links-leak-directory-note')
    // An owner of the person directory who can see A links a note in the person directory to A's note, so A's viewer sees it come in.
    // The person directory is shared by every test, so the note needs its own slug.
    await addMembership(database.db, w.t.workspace.id, w.t.directoryOwner.actor.account.id, 'viewer')
    const directoryNote = okValue(await records().create(w.t.directoryOwner, w.t.directory.slug, testNote(w.t, { title: 'Directory-only note', slug: `directory-note-${randomUUID()}` })))
    okValue(await links().create(w.t.directoryOwner, w.t.directory.slug, directoryNote.id, { targetId: w.noteA.id, kind: 'relates_to' }))
    const { json, value } = await serialisedLinks(w, w.noteA.id)

    expect(json).not.toContain('Directory-only note')
    expect(json).not.toContain(directoryNote.id)
    expect(stored(value.incoming).map((link) => link.far)).toEqual([
      { restricted: true, workspace: { id: w.t.directory.id, slug: w.t.directory.slug, name: w.t.directory.name }, personName: null },
    ])
  })

  it('shows the same links in full to someone who can see the far end', async () => {
    const w = await withLinksBothWays('links-leak-control')
    const value = okValue(await links().listForRecord(w.crossEditor, w.t.workspace.slug, w.noteA.id))

    expect(JSON.stringify(value)).toContain(SECRET_TITLE)
    expect(stored(value.incoming)).toMatchObject([{ id: w.incomingId, note: 'Secret note on B', far: { restricted: false, title: SECRET_TITLE, status: 'published' } }])
  })
})

describe('link targets', () => {
  it('lists current records of a type in every workspace the caller reaches, and no other', async () => {
    const w = await linkWorld('links-targets')
    okValue(await records().archive(w.t.editor, w.t.workspace.slug, w.secondA.id, { expectedRevision: 1 }))

    const cross = okValue(await links().listTargets(w.crossEditor, 'test_note'))
    const ids = cross.targets.map((target) => target.id)
    expect(ids).toEqual(expect.arrayContaining([w.noteA.id, w.noteB.id]))
    expect(ids).not.toContain(w.secondA.id)
    expect(cross.targets.find((target) => target.id === w.noteB.id)).toEqual({
      id: w.noteB.id,
      title: SECRET_TITLE,
      workspace: { id: w.other.id, slug: w.other.slug, name: w.other.name },
    })

    const viewer = okValue(await links().listTargets(w.t.viewer, 'test_note'))
    expect(viewer.targets.map((target) => target.id)).not.toContain(w.noteB.id)
    expect(viewer.targets.every((target) => target.workspace.id === w.t.workspace.id)).toBe(true)
    expect(cross.truncated).toBe(false)
    expect(LINK_TARGETS_MAX).toBe(1_000)
  })

  it('refuses a type the registry does not know', async () => {
    const caller = await recordCaller(database.db, 'links-targets-unknown')

    expect(refusalOf(await links().listTargets(caller, 'no_such_type'))).toBe('unknown_type')
    expect(refusalOf(await links().listTargets(caller, 'Bad Name'))).toBe('unknown_type')
  })
})

describe('refusing a hidden character in a link note', () => {
  it('refuses a note with a text-direction override, and keeps the note when it is visible', async () => {
    const w = await linkWorld('links-hidden-note')

    expect(
      await links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, { targetId: w.secondA.id, kind: 'relates_to', note: 'Same\u202Ebackups' }),
    ).toMatchObject({ kind: 'refused' })
    expect(
      okValue(await links().create(w.t.editor, w.t.workspace.slug, w.noteA.id, { targetId: w.secondA.id, kind: 'relates_to', note: 'Same backups' })),
    ).toMatchObject({ note: 'Same backups' })
  })
})
