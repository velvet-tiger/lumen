import { randomUUID } from 'node:crypto'

import { and, asc, count, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { recordRevision } from '../db/schema/index.ts'
import { findPostgresError } from '../db/workspaceConstraints.ts'
import { auditEntriesAbout, failAuditEntries } from '../testing/audit.ts'
import { uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, recordCaller, testNote, testRecordService, testRecordTypes } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'
import { createHandbookService } from './handbook.ts'
import { createRecordService } from './records.ts'
import type { CreateRecordInput, RecordView } from './records.ts'
import { createTagService } from './tags.ts'
import type { AccountRecordCaller } from '../testing/records.ts'

/**
 * Revisions (VEL-527, ADR-0013): every write keeps exactly one full copy of
 * the record, with who made it, where from, a summary and sources; history
 * reads follow the record's reach, and hide draft-era revisions from
 * viewers; a revert restores an earlier copy through the same checks as an
 * update. Against real Postgres.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const records = () => testRecordService(database.db)
const tags = () => createTagService({ db: database.db, registry: testRecordTypes, logger: silentLogger, now: () => new Date() })
const team = (label: string) => createRecordTeam(database.db, label)

async function storedRevisions(recordId: string) {
  return database.db.select().from(recordRevision).where(eq(recordRevision.recordId, recordId)).orderBy(asc(recordRevision.revision))
}

function refusalOf(outcome: { readonly kind: string; readonly refusal?: string }): string | undefined {
  expect(outcome.kind).toBe('refused')
  return outcome.refusal
}

async function tagIn(t: RecordTeam, name: string): Promise<string> {
  const outcome = await tags().create(t.editor, t.workspace.slug, { name })

  if (outcome.kind !== 'ok') {
    throw new Error(`Could not create tag ${name}`)
  }

  return outcome.value.id
}

describe('every write keeps one revision', () => {
  it('copies the record after each create, update, archive and restore, with the actor, surface, summary and sources', async () => {
    const t = await team('rev-writes')
    const library = await tagIn(t, 'Library')
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { tagIds: [library], summary: '  First draft  ', sources: ['https://example.com/a'] })))
    okValue(await records().update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'v2', tagIds: [] } }))
    okValue(await records().archive(t.owner, t.workspace.slug, created.id, { expectedRevision: 2, summary: 'No longer used' }))
    okValue(await records().restore(t.owner, t.workspace.slug, created.id, { expectedRevision: 3, sources: ['VEL-527'] }))

    const rows = await storedRevisions(created.id)

    expect(rows.map((row) => row.revision)).toEqual([1, 2, 3, 4])
    expect(rows[0]).toMatchObject({
      workspaceId: t.workspace.id,
      title: 'Backup policy',
      slug: 'backup-policy',
      status: 'draft',
      ownerId: t.person.id,
      body: '# Backups\n\nNightly.',
      fields: { topic: 'backups' },
      classification: 'internal',
      archived: false,
      tags: [{ id: library, name: 'Library' }],
      actorKind: 'account',
      actorAccountId: t.editor.actor.account.id,
      actorCredentialId: null,
      surface: 'api',
      summary: 'First draft',
      sources: ['https://example.com/a'],
      revertedFrom: null,
    })
    expect(rows[1]).toMatchObject({ body: 'v2', tags: [], summary: null, sources: [] })
    expect(rows[2]).toMatchObject({ archived: true, actorAccountId: t.owner.actor.account.id, summary: 'No longer used' })
    expect(rows[3]).toMatchObject({ archived: false, sources: ['VEL-527'] })
    expect(rows[0]?.createdAt.toISOString()).toBe(created.createdAt.toISOString())
  })

  it('keeps the tag names a revision was made with after a rename', async () => {
    const t = await team('rev-rename')
    const tagId = await tagIn(t, 'Ops')
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { tagIds: [tagId] })))
    const renamed = await tags().rename(t.editor, t.workspace.slug, tagId, { name: 'Operations' })
    expect(renamed.kind).toBe('ok')
    okValue(await records().update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'v2' } }))

    expect((await storedRevisions(created.id)).map((row) => row.tags)).toEqual([[{ id: tagId, name: 'Ops' }], [{ id: tagId, name: 'Operations' }]])
  })

  it('keeps no revision for a write that rolls back, or one that is stale', async () => {
    const t = await team('rev-rollback')
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t)))
    const restore = await failAuditEntries(database.db, { action: 'record.updated', targetId: created.id })

    try {
      await expect(records().update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'lost' } })).rejects.toThrow()
    } finally {
      await restore()
    }

    expect((await records().update(t.editor, t.workspace.slug, created.id, { expectedRevision: 7, changes: { body: 'stale' } })).kind).toBe('stale')
    expect((await storedRevisions(created.id)).map((row) => row.revision)).toEqual([1])
  })

  it('keeps no revision for a create that rolls back', async () => {
    const t = await team('rev-rollback-create')
    // The team's Person is one revision already in this workspace, so count from a baseline.
    const revisionsInWorkspace = async () => {
      const [row] = await database.db.select({ revisions: count() }).from(recordRevision).where(eq(recordRevision.workspaceId, t.workspace.id))
      return row?.revisions
    }
    const before = await revisionsInWorkspace()
    const restore = await failAuditEntries(database.db, { action: 'record.created', workspaceId: t.workspace.id })

    try {
      await expect(records().create(t.editor, t.workspace.slug, testNote(t))).rejects.toThrow()
    } finally {
      await restore()
    }

    expect(await revisionsInWorkspace()).toBe(before)
  })
})

describe('provenance', () => {
  it('refuses a write from MCP without a summary and a source, and keeps both when given', async () => {
    const t = await team('rev-mcp')
    const agent: AccountRecordCaller = { ...t.editor, surface: 'mcp' }

    const missing = await records().create(agent, t.workspace.slug, testNote(t))
    expect(missing).toMatchObject({ kind: 'refused', refusal: 'provenance_required' })
    expect(missing.kind === 'refused' ? missing.issues.map((issue) => issue.path) : []).toEqual(['summary', 'sources'])
    expect(refusalOf(await records().create(agent, t.workspace.slug, testNote(t, { summary: 'Adds a note', sources: [] })))).toBe('provenance_required')

    const created = okValue(await records().create(agent, t.workspace.slug, testNote(t, { summary: 'Adds a note', sources: ['docs/plans/plan.md'] })))
    expect(refusalOf(await records().update(agent, t.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'x' } }))).toBe('provenance_required')
    expect(refusalOf(await records().archive(agent, t.workspace.slug, created.id, { expectedRevision: 1, summary: 'Old' }))).toBe('provenance_required')
    expect(refusalOf(await records().revert(agent, t.workspace.slug, created.id, { expectedRevision: 1, toRevision: 1 }))).toBe('provenance_required')

    expect((await storedRevisions(created.id))[0]).toMatchObject({ surface: 'mcp', summary: 'Adds a note', sources: ['docs/plans/plan.md'] })
  })

  it('refuses a summary or sources past their limits, or with hidden characters', async () => {
    const t = await team('rev-limits')

    expect(refusalOf(await records().create(t.editor, t.workspace.slug, testNote(t, { summary: 'x'.repeat(501) })))).toBe('invalid_input')
    expect(refusalOf(await records().create(t.editor, t.workspace.slug, testNote(t, { summary: '   ' })))).toBe('invalid_input')
    expect(refusalOf(await records().create(t.editor, t.workspace.slug, testNote(t, { summary: 'Hidden​mark' })))).toBe('invalid_input')
    expect(refusalOf(await records().create(t.editor, t.workspace.slug, testNote(t, { sources: Array.from({ length: 21 }, (_, index) => `LIT-${index}`) })))).toBe(
      'invalid_input',
    )
    expect(refusalOf(await records().create(t.editor, t.workspace.slug, testNote(t, { sources: ['x'.repeat(2001)] })))).toBe('invalid_input')
    expect(refusalOf(await records().create(t.editor, t.workspace.slug, testNote(t, { sources: [''] })))).toBe('invalid_input')
    expect(refusalOf(await records().create(t.editor, t.workspace.slug, testNote(t, { sources: ['a\u0000b'] })))).toBe('invalid_input')
    okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { summary: 'x'.repeat(500), sources: Array.from({ length: 20 }, () => 'y'.repeat(2000)) })))
  })
})

describe('reading history', () => {
  it('lists revisions newest first, in pages, with the actor’s name, and reads one in full', async () => {
    const t = await team('rev-read')
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t)))

    for (const revision of [1, 2, 3]) {
      okValue(await records().update(t.editor, t.workspace.slug, created.id, { expectedRevision: revision, changes: { body: `v${revision + 1}` } }))
    }

    const first = okValue(await records().listRevisions(t.viewer, t.workspace.slug, created.id, { limit: 3 }))
    expect(first.revisions.map((revision) => revision.revision)).toEqual([4, 3, 2])
    expect(first.hiddenCount).toBe(0)
    expect(first.revisions[0]).toMatchObject({ actor: { kind: 'account', accountId: t.editor.actor.account.id, name: t.editor.actor.account.name }, surface: 'api', title: 'Backup policy' })
    expect(first.nextCursor).toBe('2')

    const second = okValue(await records().listRevisions(t.viewer, t.workspace.slug, created.id, { cursor: first.nextCursor ?? '', limit: 3 }))
    expect(second.revisions.map((revision) => revision.revision)).toEqual([1])
    expect(second.nextCursor).toBeNull()
    expect(refusalOf(await records().listRevisions(t.viewer, t.workspace.slug, created.id, { cursor: 'abc' }))).toBe('invalid_cursor')

    const one = okValue(await records().getRevision(t.viewer, t.workspace.slug, created.id, 1))
    expect(one).toMatchObject({ revision: 1, body: '# Backups\n\nNightly.', fields: { topic: 'backups' }, owner: { id: t.person.id, name: 'Alex Example' }, tags: [] })
    expect(refusalOf(await records().getRevision(t.viewer, t.workspace.slug, created.id, 99))).toBe('not_found')
  })

  it('answers not_found to a caller who cannot reach the record, and for a record in another workspace', async () => {
    const t = await team('rev-isolation')
    const other = await team('rev-isolation-other')
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t)))

    expect(refusalOf(await records().listRevisions(other.owner, t.workspace.slug, created.id, {}))).toBe('not_found')
    expect(refusalOf(await records().getRevision(other.owner, t.workspace.slug, created.id, 1))).toBe('not_found')
    // The record exists, but not in the workspace named.
    expect(refusalOf(await records().listRevisions(other.owner, other.workspace.slug, created.id, {}))).toBe('not_found')
    expect(refusalOf(await records().revert(other.owner, other.workspace.slug, created.id, { expectedRevision: 1, toRevision: 1 }))).toBe('not_found')
  })
})

describe('reverting', () => {
  it('restores an earlier revision as a new one, with the revision it came from and its own audit entry', async () => {
    const t = await team('rev-revert')
    const ops = await tagIn(t, 'Ops')
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { tagIds: [ops] })))
    okValue(
      await records().update(t.editor, t.workspace.slug, created.id, {
        expectedRevision: 1,
        changes: { title: 'Restore policy', status: 'published', body: 'Changed', fields: { topic: 'restores', pages: 3 }, reviewBy: null, tagIds: [] },
      }),
    )

    const reverted = okValue(await records().revert(t.editor, t.workspace.slug, created.id, { expectedRevision: 2, toRevision: 1, summary: 'Back to the first draft' }))

    expect(reverted).toMatchObject({
      revision: 3,
      title: created.title,
      slug: created.slug,
      status: 'draft',
      body: created.body,
      fields: { topic: 'backups' },
      reviewBy: created.reviewBy,
      tags: [{ id: ops, name: 'Ops', archived: false }],
    })
    expect((await storedRevisions(created.id)).at(-1)).toMatchObject({ revision: 3, revertedFrom: 1, summary: 'Back to the first draft' })

    const entry = (await auditEntriesAbout(database.db, created.id)).at(-1)
    expect(entry).toMatchObject({ action: 'record.reverted', details: { type: 'test_note', revision: 3, revertedFrom: 1 } })
  })

  it('answers stale, changing nothing, when the record moved on', async () => {
    const t = await team('rev-revert-stale')
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t)))
    okValue(await records().update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'v2' } }))

    const outcome = await records().revert(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, toRevision: 1 })

    expect(outcome.kind).toBe('stale')
    expect(outcome.kind === 'stale' ? outcome.current.revision : null).toBe(2)
    expect((await storedRevisions(created.id)).length).toBe(2)
  })

  it('refuses a viewer, an archived record, an unknown revision and the current revision', async () => {
    const t = await team('rev-revert-refuse')
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t)))
    okValue(await records().update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'v2' } }))

    expect(refusalOf(await records().revert(t.viewer, t.workspace.slug, created.id, { expectedRevision: 2, toRevision: 1 }))).toBe('forbidden')
    expect(refusalOf(await records().revert(t.editor, t.workspace.slug, created.id, { expectedRevision: 2, toRevision: 9 }))).toBe('not_found')
    expect(refusalOf(await records().revert(t.editor, t.workspace.slug, created.id, { expectedRevision: 2, toRevision: 2 }))).toBe('no_change')

    okValue(await records().archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 2 }))
    expect(refusalOf(await records().revert(t.editor, t.workspace.slug, created.id, { expectedRevision: 3, toRevision: 1 }))).toBe('archived')
    expect((await storedRevisions(created.id)).length).toBe(3)
  })

  it('refuses an old copy the type no longer allows, with issues', async () => {
    const t = await team('rev-revert-invalid')
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t)))
    const [first] = await storedRevisions(created.id)

    if (first === undefined) {
      throw new Error('No first revision')
    }

    // An old revision whose fields no longer fit: as if the type had since tightened its schema.
    await database.db.insert(recordRevision).values({ ...first, revision: 50, fields: { topic: '', retired: true }, createdAt: new Date() })

    const outcome = await records().revert(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, toRevision: 50 })

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'invalid_input' })
    expect(outcome.kind === 'refused' ? outcome.issues.map((issue) => issue.path) : []).toEqual(expect.arrayContaining(['toRevision', 'fields.topic']))
  })

  it('refuses an archived tag the record no longer has, and a slug another record has taken', async () => {
    const t = await team('rev-revert-clash')
    const old = await tagIn(t, 'Old')
    const tagged = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Tagged', tagIds: [old] })))
    okValue(await records().update(t.editor, t.workspace.slug, tagged.id, { expectedRevision: 1, changes: { tagIds: [] } }))
    expect((await tags().archive(t.editor, t.workspace.slug, old)).kind).toBe('ok')

    expect(refusalOf(await records().revert(t.editor, t.workspace.slug, tagged.id, { expectedRevision: 2, toRevision: 1 }))).toBe('tag_invalid')

    const moved = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Alpha' })))
    okValue(await records().update(t.editor, t.workspace.slug, moved.id, { expectedRevision: 1, changes: { slug: 'beta' } }))
    okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Alpha' })))

    expect(refusalOf(await records().revert(t.editor, t.workspace.slug, moved.id, { expectedRevision: 2, toRevision: 1 }))).toBe('slug_taken')
    expect((await storedRevisions(moved.id)).length).toBe(2)
  })
})

describe('the record_revision table', () => {
  it('refuses an update and a delete made by hand', async () => {
    const t = await team('rev-table')
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t)))
    const one = and(eq(recordRevision.recordId, created.id), eq(recordRevision.revision, 1))

    const changing = await database.db.update(recordRevision).set({ title: 'Rewritten' }).where(one).then(() => null, (error: unknown) => error)
    const deleting = await database.db.delete(recordRevision).where(one).then(() => null, (error: unknown) => error)

    for (const error of [changing, deleting]) {
      expect(findPostgresError(error)?.code).toBe('23001')
      expect(findPostgresError(error)?.constraint_name).toBe('record_revision_kept')
    }

    expect((await storedRevisions(created.id))[0]?.title).toBe('Backup policy')
  })

  it('refuses a TRUNCATE', async () => {
    const error = await database.db.execute(sql`truncate record_revision`).then(() => null, (failure: unknown) => failure)

    expect(findPostgresError(error)?.code).toBe('23001')
    expect(findPostgresError(error)?.constraint_name).toBe('record_revision_kept')
  })

  it('refuses a delete even when a temporary table named record hides the real one (migration 0016)', async () => {
    const t = await team('rev-temp-table')
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t)))

    // One connection: a temporary table is seen only by the session that made it, and pg_temp comes first on its path.
    const error = await database.db
      .transaction(async (tx) => {
        await tx.execute(sql`create temporary table record (id text) on commit drop`)
        await tx.delete(recordRevision).where(eq(recordRevision.recordId, created.id))
      })
      .then(() => null, (failure: unknown) => failure)

    expect(findPostgresError(error)?.constraint_name).toBe('record_revision_kept')
    expect((await storedRevisions(created.id)).length).toBe(1)
  })

  it('goes with its record on a hard delete, while the audit entry stays', async () => {
    const t = await team('rev-delete')
    const admin = await recordCaller(database.db, 'rev-delete-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    const created = okValue(await records().create(t.editor, t.workspace.slug, testNote(t)))
    okValue(await records().archive(t.editor, t.workspace.slug, created.id, { expectedRevision: 1 }))

    expect(await records().hardDelete(admin, created.id, { expectedRevision: 2 })).toEqual({ kind: 'ok', value: null })

    expect(await storedRevisions(created.id)).toEqual([])
    expect((await auditEntriesAbout(database.db, created.id)).map((entry) => entry.action)).toContain('record.deleted')
  })
})

describe('pages: moves, drafts and reverts (production types)', () => {
  const pageRecords = () => createRecordService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
  const handbook = () => createHandbookService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })

  async function member(workspaceId: string, label: string, role: 'owner' | 'editor' | 'viewer'): Promise<AccountRecordCaller> {
    const caller = await recordCaller(database.db, label)

    await addMembership(database.db, workspaceId, caller.actor.account.id, role)
    return caller
  }

  async function pageWorld(label: string) {
    const workspace = await createTestWorkspace(database.db, `${label}-ws`)
    // The owner writes the Person, which must sit in the same workspace as the pages it owns (ADR-0031).
    const owner = await member(workspace.id, `${label}-owner`, 'owner')
    const editor = await member(workspace.id, `${label}-editor`, 'editor')
    const viewer = await member(workspace.id, `${label}-viewer`, 'viewer')
    const person = okValue(
      await pageRecords().create(owner, workspace.slug, {
        type: 'person',
        title: 'Sam Author',
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail(`${label}-person`) },
        classification: 'personal_information',
      }),
    )
    const page = (title: string, overrides: Partial<CreateRecordInput> = {}): CreateRecordInput => ({
      type: 'page',
      title,
      status: 'published',
      ownerId: person.id,
      body: `# ${title}`,
      fields: {},
      classification: 'internal',
      ...overrides,
    })

    return { workspace, owner, editor, viewer, page }
  }

  it('reverts a Person through the Person rules: a taken email and a manager loop are refused', async () => {
    const w = await pageWorld('rev-person')
    const person = (title: string, email: string, manager?: string): CreateRecordInput => ({
      type: 'person',
      title,
      slug: `person-${randomUUID()}`,
      status: 'active',
      body: '',
      fields: { email, ...(manager === undefined ? {} : { manager }) },
      classification: 'personal_information',
    })
    const firstEmail = uniqueEmail('rev-person-first')
    const a = okValue(await pageRecords().create(w.owner, w.workspace.slug,person('Ari', firstEmail)))
    okValue(await pageRecords().update(w.owner, w.workspace.slug,a.id, { expectedRevision: 1, changes: { fields: { email: uniqueEmail('rev-person-second') } } }))
    okValue(await pageRecords().create(w.owner, w.workspace.slug,person('Bo', firstEmail)))

    expect(refusalOf(await pageRecords().revert(w.owner, w.workspace.slug,a.id, { expectedRevision: 2, toRevision: 1 }))).toBe('email_taken')

    // C once reported to D; now D reports to C, so C's old manager would make a loop.
    const c = okValue(await pageRecords().create(w.owner, w.workspace.slug,person('Cy', uniqueEmail('rev-person-c'))))
    const d = okValue(await pageRecords().create(w.owner, w.workspace.slug,person('Di', uniqueEmail('rev-person-d'))))
    okValue(await pageRecords().update(w.owner, w.workspace.slug,c.id, { expectedRevision: 1, changes: { fields: { ...c.fields, manager: d.id } } }))
    okValue(await pageRecords().update(w.owner, w.workspace.slug,c.id, { expectedRevision: 2, changes: { fields: c.fields } }))
    okValue(await pageRecords().update(w.owner, w.workspace.slug,d.id, { expectedRevision: 1, changes: { fields: { ...d.fields, manager: c.id } } }))

    expect(refusalOf(await pageRecords().revert(w.owner, w.workspace.slug,c.id, { expectedRevision: 3, toRevision: 2 }))).toBe('manager_cycle')
    expect((await storedRevisions(c.id)).length).toBe(3)
  })

  it('keeps a revision for a move, with its provenance', async () => {
    const w = await pageWorld('rev-move')
    const parent = okValue(await pageRecords().create(w.editor, w.workspace.slug, w.page('Parent')))
    const child = okValue(await pageRecords().create(w.editor, w.workspace.slug, w.page('Child')))

    const moved = await handbook().move(w.editor, w.workspace.slug, child.id, { expectedRevision: 1, parentId: parent.id, summary: 'Groups the pages' })

    expect(moved.kind).toBe('ok')
    expect((await storedRevisions(child.id)).map((row) => [row.revision, row.summary])).toEqual([
      [1, null],
      [2, 'Groups the pages'],
    ])
    const unexplained = await handbook().move({ ...w.editor, surface: 'mcp' }, w.workspace.slug, child.id, { expectedRevision: 2, parentId: null, summary: 'Top' })
    expect(unexplained).toMatchObject({ kind: 'refused', refusal: 'provenance_required' })
    // One issue per field left out, as a record write gives.
    expect(unexplained.kind === 'refused' ? unexplained.issues.map((issue) => issue.path) : []).toEqual(['sources'])
  })

  it('hides draft revisions from a viewer, and counts them', async () => {
    const w = await pageWorld('rev-drafts')
    const draft = okValue(await pageRecords().create(w.editor, w.workspace.slug, w.page('Draft rota', { status: 'draft' })))
    okValue(await pageRecords().update(w.editor, w.workspace.slug, draft.id, { expectedRevision: 1, changes: { body: 'Still drafting' } }))
    okValue(await pageRecords().update(w.editor, w.workspace.slug, draft.id, { expectedRevision: 2, changes: { status: 'published', title: 'Rota' } }))

    const seen = okValue(await pageRecords().listRevisions(w.viewer, w.workspace.slug, draft.id, {}))
    expect(seen.revisions.map((revision) => revision.revision)).toEqual([3])
    expect(seen.hiddenCount).toBe(2)
    expect(JSON.stringify(seen)).not.toContain('Draft rota')
    expect(refusalOf(await pageRecords().getRevision(w.viewer, w.workspace.slug, draft.id, 1))).toBe('not_found')

    const editorView = okValue(await pageRecords().listRevisions(w.editor, w.workspace.slug, draft.id, {}))
    expect(editorView.revisions.map((revision) => revision.revision)).toEqual([3, 2, 1])
    expect(editorView.hiddenCount).toBe(0)
  })

  it('leaves a page where it sits in the tree when it is reverted', async () => {
    const w = await pageWorld('rev-page-revert')
    const parent = okValue(await pageRecords().create(w.editor, w.workspace.slug, w.page('Parent')))
    const child = okValue(await pageRecords().create(w.editor, w.workspace.slug, w.page('Child', { parentId: parent.id })))
    expect((await handbook().move(w.editor, w.workspace.slug, child.id, { expectedRevision: 1, parentId: null })).kind).toBe('ok')

    const reverted: RecordView = okValue(await pageRecords().revert(w.editor, w.workspace.slug, child.id, { expectedRevision: 2, toRevision: 1 }))
    const tree = okValue(await handbook().readTree(w.editor, w.workspace.slug, {}))

    expect(reverted.revision).toBe(3)
    expect(tree.pages.find((page) => page.id === child.id)?.parentId).toBeNull()
  })
})
