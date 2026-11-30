import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { tag, workspaceMember } from '../db/schema/index.ts'
import { auditEntriesAbout, failAuditEntries } from '../testing/audit.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordingLogger, silentLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, recordCaller, testNote, testRecordService, testRecordTypes, withStepBeforeTransaction } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { createTestWorkspace } from '../testing/workspaces.ts'
import type {} from './records.ts'
import { createTagService, TAGS_PER_WORKSPACE_MAX } from './tags.ts'
import type { TagOutcome, TagService, TagView } from './tags.ts'
import type { AccountRecordCaller } from '../testing/records.ts'

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const tags = (): TagService => createTagService({ db: database.db, registry: testRecordTypes, logger: silentLogger, now: () => new Date() })

function tagValue<Value>(outcome: TagOutcome<Value>): Value {
  if (outcome.kind !== 'ok') {
    throw new Error(`Expected ok, got ${JSON.stringify(outcome)}`)
  }

  return outcome.value
}

function refusalOf(outcome: TagOutcome<unknown>): string | undefined {
  expect(outcome.kind).toBe('refused')
  return outcome.kind === 'refused' ? outcome.refusal : undefined
}

async function create(team: RecordTeam, name: string, as: AccountRecordCaller = team.editor): Promise<TagView> {
  return tagValue(await tags().create(as, team.workspace.slug, { name }))
}

describe('managing a workspace’s tags', () => {
  it('lets an editor create, rename, archive, restore and delete a tag, with an audit entry naming only its id each time', async () => {
    const t = await createRecordTeam(database.db, 'tags-life')

    const created = await create(t, '  Software engineering  ')
    expect(created).toMatchObject({ workspaceId: t.workspace.id, name: 'Software engineering', archived: false, records: 0 })

    expect(tagValue(await tags().rename(t.editor, t.workspace.slug, created.id, { name: 'Engineering' }))).toMatchObject({ name: 'Engineering' })
    expect(tagValue(await tags().archive(t.owner, t.workspace.slug, created.id))).toMatchObject({ archived: true })
    expect(tagValue(await tags().restore(t.editor, t.workspace.slug, created.id))).toMatchObject({ archived: false })
    expect(tagValue(await tags().remove(t.editor, t.workspace.slug, created.id))).toBeNull()

    expect(await database.db.select().from(tag).where(eq(tag.id, created.id))).toEqual([])

    const entries = await auditEntriesAbout(database.db, created.id)
    expect(entries.map((entry) => entry.action)).toEqual(['tag.created', 'tag.renamed', 'tag.archived', 'tag.restored', 'tag.deleted'])
    for (const entry of entries) {
      // No name, before or after (decision 40).
      expect(entry).toMatchObject({ targetType: 'tag', workspaceId: t.workspace.id, surface: 'api', actorKind: 'account', details: {} })
    }
  })

  it('lets any member read the list, current tags first, and archived ones only when asked', async () => {
    const t = await createRecordTeam(database.db, 'tags-list')
    const finance = await create(t, 'Finance')
    await create(t, 'hr')
    await create(t, 'Clinical operations')
    tagValue(await tags().archive(t.editor, t.workspace.slug, finance.id))

    const current = tagValue(await tags().list(t.viewer, t.workspace.slug, {}))
    expect(current.map((view) => view.name)).toEqual(['Clinical operations', 'hr'])

    const all = tagValue(await tags().list(t.viewer, t.workspace.slug, { includeArchived: true }))
    expect(all.map((view) => [view.name, view.archived])).toEqual([
      ['Clinical operations', false],
      ['hr', false],
      ['Finance', true],
    ])
  })

  it('counts the records carrying a tag, archived records included', async () => {
    const t = await createRecordTeam(database.db, 'tags-count')
    const hr = await create(t, 'HR')
    const note = okValue(await testRecordService(database.db).create(t.editor, t.workspace.slug, testNote(t, { tagIds: [hr.id] })))
    okValue(await testRecordService(database.db).archive(t.editor, t.workspace.slug, note.id, { expectedRevision: note.revision }))

    const [listed] = tagValue(await tags().list(t.viewer, t.workspace.slug, {}))

    expect(listed).toMatchObject({ id: hr.id, records: 1 })
  })

  it('refuses a viewer every change, and gives an outsider not_found', async () => {
    const t = await createRecordTeam(database.db, 'tags-roles')
    const hr = await create(t, 'HR')
    const outsider = await recordCaller(database.db, 'tags-outsider')

    expect(refusalOf(await tags().create(t.viewer, t.workspace.slug, { name: 'IT' }))).toBe('forbidden')
    expect(refusalOf(await tags().rename(t.viewer, t.workspace.slug, hr.id, { name: 'People' }))).toBe('forbidden')
    expect(refusalOf(await tags().archive(t.viewer, t.workspace.slug, hr.id))).toBe('forbidden')
    expect(refusalOf(await tags().remove(t.viewer, t.workspace.slug, hr.id))).toBe('forbidden')

    expect(refusalOf(await tags().list(outsider, t.workspace.slug, {}))).toBe('not_found')
    expect(refusalOf(await tags().create(outsider, t.workspace.slug, { name: 'IT' }))).toBe('not_found')
    expect(refusalOf(await tags().list(t.viewer, 'no-such-workspace', {}))).toBe('not_found')
  })

  it('keeps workspaces apart: a tag in another workspace is not_found, and a name may repeat across them', async () => {
    const t = await createRecordTeam(database.db, 'tags-iso')
    const other = await createRecordTeam(database.db, 'tags-iso-other')
    const theirs = await create(other, 'HR')

    // The same name in another workspace is a different tag.
    expect((await create(t, 'HR')).id).not.toBe(theirs.id)
    expect(refusalOf(await tags().rename(t.editor, t.workspace.slug, theirs.id, { name: 'Mine now' }))).toBe('not_found')
    expect(refusalOf(await tags().archive(t.editor, t.workspace.slug, theirs.id))).toBe('not_found')
    expect(refusalOf(await tags().remove(t.editor, t.workspace.slug, theirs.id))).toBe('not_found')
    expect(refusalOf(await tags().rename(t.editor, other.workspace.slug, theirs.id, { name: 'Mine now' }))).toBe('not_found')
    expect(tagValue(await tags().list(other.viewer, other.workspace.slug, {})).map((view) => view.name)).toEqual(['HR'])
  })

  it('refuses a name another tag has, ignoring case, on create and on rename, and allows changing a tag’s own case', async () => {
    const t = await createRecordTeam(database.db, 'tags-names')
    const legal = await create(t, 'Legal')
    const finance = await create(t, 'Finance')

    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, { name: 'LEGAL' }))).toBe('tag_name_taken')
    expect(refusalOf(await tags().rename(t.editor, t.workspace.slug, finance.id, { name: 'legal' }))).toBe('tag_name_taken')
    expect(tagValue(await tags().rename(t.editor, t.workspace.slug, legal.id, { name: 'LEGAL' }))).toMatchObject({ name: 'LEGAL' })

    // An archived tag keeps its name.
    tagValue(await tags().archive(t.editor, t.workspace.slug, finance.id))
    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, { name: 'finance' }))).toBe('tag_name_taken')
  })

  it('refuses a blank, overlong or malformed name, and an unknown input', async () => {
    const t = await createRecordTeam(database.db, 'tags-input')

    expect(await tags().create(t.editor, t.workspace.slug, { name: '   ' })).toMatchObject({ kind: 'refused', refusal: 'invalid_input', issues: [{ path: 'name' }] })
    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, { name: 'x'.repeat(81) }))).toBe('invalid_input')
    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, { name: 'a\u0000b' }))).toBe('invalid_input')
    // A variable, not a literal, so TypeScript lets the extra key through, as JSON from a caller would.
    const withParent = { name: 'IT', parent: 'x' }
    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, withParent))).toBe('invalid_input')
    expect(refusalOf(await tags().rename(t.editor, t.workspace.slug, 'no-such-tag', { name: 'IT' }))).toBe('not_found')
  })

  it('refuses a name with an invisible character, so a look-alike of another name cannot exist', async () => {
    const t = await createRecordTeam(database.db, 'tags-lookalike')
    await create(t, 'HR')

    for (const lookalike of ['H\u200BR', 'HR\u202E', '\u2060HR', 'H\tR', 'H\u034FR', 'H\u3164R', 'HR\uFE0F']) {
      expect(await tags().create(t.editor, t.workspace.slug, { name: lookalike }), JSON.stringify(lookalike)).toMatchObject({
        kind: 'refused',
        refusal: 'invalid_input',
        issues: [{ path: 'name', message: expect.stringContaining('visible characters only') }],
      })
    }

    // Normalised to NFC, so the two ways of writing "é" are one name.
    const composed = await create(t, 'Caf\u00E9')
    expect(composed.name).toBe('Caf\u00E9')
    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, { name: 'Cafe\u0301' }))).toBe('tag_name_taken')
    expect(refusalOf(await tags().rename(t.editor, t.workspace.slug, composed.id, { name: 'H\u200BR' }))).toBe('invalid_input')
  })

  it('stores spaces as single plain spaces, so a no-break space or a double space is the same name', async () => {
    const t = await createRecordTeam(database.db, 'tags-spaces')
    const sales = await create(t, 'Sales\u00A0and  marketing')

    expect(sales.name).toBe('Sales and marketing')
    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, { name: 'Sales and marketing' }))).toBe('tag_name_taken')
    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, { name: 'sales  and\u2003marketing' }))).toBe('tag_name_taken')

    // A rename that only changes the spacing is no change after normalising: no audit entry.
    expect(tagValue(await tags().rename(t.editor, t.workspace.slug, sales.id, { name: 'Sales\u00A0and marketing' }))).toMatchObject({ updatedAt: sales.updatedAt })
    expect((await auditEntriesAbout(database.db, sales.id)).map((entry) => entry.action)).toEqual(['tag.created'])
  })

  it(`refuses a tag past ${TAGS_PER_WORKSPACE_MAX} in a workspace, counting archived ones`, async () => {
    const t = await createRecordTeam(database.db, 'tags-cap')
    // Written straight to the table: the service's way would take 499 round trips.
    await database.db.insert(tag).values(
      Array.from({ length: TAGS_PER_WORKSPACE_MAX - 1 }, (_, index) => ({ id: `${t.workspace.id}-${index}`, workspaceId: t.workspace.id, name: `Area ${index}`, archivedAt: index === 0 ? new Date() : null })),
    )

    const last = await create(t, 'The last one')
    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, { name: 'One too many' }))).toBe('tag_limit_reached')

    // Deleting an unused tag makes room again.
    tagValue(await tags().remove(t.editor, t.workspace.slug, last.id))
    expect(await create(t, 'One too many')).toMatchObject({ name: 'One too many' })
  })

  it('counts the tags inside the create’s transaction, so one made since the first check counts', async () => {
    const t = await createRecordTeam(database.db, 'tags-cap-race')
    await database.db.insert(tag).values(
      Array.from({ length: TAGS_PER_WORKSPACE_MAX - 1 }, (_, index) => ({ id: `${t.workspace.id}-${index}`, workspaceId: t.workspace.id, name: `Area ${index}` })),
    )
    const takeTheLast = async () => {
      await create(t, 'Taken first')
    }
    const service = createTagService({ db: withStepBeforeTransaction(database.db, takeTheLast), registry: testRecordTypes, logger: silentLogger, now: () => new Date() })

    expect(refusalOf(await service.create(t.editor, t.workspace.slug, { name: 'Second' }))).toBe('tag_limit_reached')
  })

  it('treats a rename to the same name as no change, with no audit entry, and a change of letter case as a rename', async () => {
    const t = await createRecordTeam(database.db, 'tags-same-name')
    const hr = await create(t, 'hr')

    const same = tagValue(await tags().rename(t.editor, t.workspace.slug, hr.id, { name: '  hr ' }))
    expect(same).toMatchObject({ name: 'hr', updatedAt: hr.updatedAt })
    expect((await auditEntriesAbout(database.db, hr.id)).map((entry) => entry.action)).toEqual(['tag.created'])

    expect(tagValue(await tags().rename(t.editor, t.workspace.slug, hr.id, { name: 'HR' }))).toMatchObject({ name: 'HR' })
    expect((await auditEntriesAbout(database.db, hr.id)).map((entry) => entry.action)).toEqual(['tag.created', 'tag.renamed'])
  })

  it('refuses archiving an archived tag and restoring a current one', async () => {
    const t = await createRecordTeam(database.db, 'tags-states')
    const it = await create(t, 'IT')

    expect(refusalOf(await tags().restore(t.editor, t.workspace.slug, it.id))).toBe('not_archived')
    tagValue(await tags().archive(t.editor, t.workspace.slug, it.id))
    expect(refusalOf(await tags().archive(t.editor, t.workspace.slug, it.id))).toBe('already_archived')
  })

  it('refuses deleting a tag a record carries, archived or not, and deletes it once no record does', async () => {
    const t = await createRecordTeam(database.db, 'tags-in-use')
    const hr = await create(t, 'HR')
    const records = testRecordService(database.db)
    const note = okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { tagIds: [hr.id] })))

    expect(refusalOf(await tags().remove(t.editor, t.workspace.slug, hr.id))).toBe('tag_in_use')
    tagValue(await tags().archive(t.editor, t.workspace.slug, hr.id))
    expect(refusalOf(await tags().remove(t.editor, t.workspace.slug, hr.id))).toBe('tag_in_use')

    okValue(await records.update(t.editor, t.workspace.slug, note.id, { expectedRevision: note.revision, changes: { tagIds: [] } }))

    expect(tagValue(await tags().remove(t.editor, t.workspace.slug, hr.id))).toBeNull()
  })

  it('refuses a write by someone demoted to viewer after the first check', async () => {
    const t = await createRecordTeam(database.db, 'tags-demoted')
    const demote = async () => {
      await database.db
        .update(workspaceMember)
        .set({ role: 'viewer' })
        .where(and(eq(workspaceMember.workspaceId, t.workspace.id), eq(workspaceMember.userId, t.editor.actor.account.id)))
    }
    const service = createTagService({ db: withStepBeforeTransaction(database.db, demote), registry: testRecordTypes, logger: silentLogger, now: () => new Date() })

    expect(refusalOf(await service.create(t.editor, t.workspace.slug, { name: 'IT' }))).toBe('forbidden')
    expect(tagValue(await tags().list(t.owner, t.workspace.slug, {}))).toEqual([])
  })

  it('refuses a delete when a record gained the tag after the first check', async () => {
    const t = await createRecordTeam(database.db, 'tags-delete-race')
    const hr = await create(t, 'HR')
    const tagIt = async () => {
      okValue(await testRecordService(database.db).create(t.editor, t.workspace.slug, testNote(t, { tagIds: [hr.id] })))
    }
    const service = createTagService({ db: withStepBeforeTransaction(database.db, tagIt), registry: testRecordTypes, logger: silentLogger, now: () => new Date() })

    expect(refusalOf(await service.remove(t.editor, t.workspace.slug, hr.id))).toBe('tag_in_use')
  })

  it('changes nothing when the audit entry cannot be written', async () => {
    const t = await createRecordTeam(database.db, 'tags-rollback')
    const restore = await failAuditEntries(database.db, { workspaceId: t.workspace.id, action: 'tag.created' })

    try {
      await expect(tags().create(t.editor, t.workspace.slug, { name: 'IT' })).rejects.toThrow()
    } finally {
      await restore()
    }

    expect(await database.db.select().from(tag).where(eq(tag.workspaceId, t.workspace.id))).toEqual([])
  })

  it('logs ids only, never the name', async () => {
    const t = await createRecordTeam(database.db, 'tags-log')
    const { logger, lines } = createRecordingLogger()
    const service = createTagService({ db: database.db, registry: testRecordTypes, logger, now: () => new Date() })

    tagValue(await service.create(t.editor, t.workspace.slug, { name: 'Secret area name' }))

    expect(lines.length).toBeGreaterThan(0)
    expect(JSON.stringify(lines)).not.toContain('Secret area name')
  })

  it('reaches a workspace written straight to the table with no members as not_found', async () => {
    const empty = await createTestWorkspace(database.db, 'tags-empty')
    const t = await createRecordTeam(database.db, 'tags-empty-team')

    expect(refusalOf(await tags().list(t.owner, empty.slug, {}))).toBe('not_found')
  })
})
