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

    const created = await create(t, '  Surveying  ')
    expect(created).toMatchObject({ workspaceId: t.workspace.id, name: 'Surveying', archived: false, records: 0 })

    expect(tagValue(await tags().rename(t.editor, t.workspace.slug, created.id, { name: 'Survey' }))).toMatchObject({ name: 'Survey' })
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
    const fleet = await create(t, 'Fleet')
    await create(t, 'hq')
    await create(t, 'Catering operations')
    tagValue(await tags().archive(t.editor, t.workspace.slug, fleet.id))

    const current = tagValue(await tags().list(t.viewer, t.workspace.slug, {}))
    expect(current.map((view) => view.name)).toEqual(['Catering operations', 'hq'])

    const all = tagValue(await tags().list(t.viewer, t.workspace.slug, { includeArchived: true }))
    expect(all.map((view) => [view.name, view.archived])).toEqual([
      ['Catering operations', false],
      ['hq', false],
      ['Fleet', true],
    ])
  })

  it('counts the records carrying a tag, archived records included', async () => {
    const t = await createRecordTeam(database.db, 'tags-count')
    const hq = await create(t, 'HQ')
    const note = okValue(await testRecordService(database.db).create(t.editor, t.workspace.slug, testNote(t, { tagIds: [hq.id] })))
    okValue(await testRecordService(database.db).archive(t.editor, t.workspace.slug, note.id, { expectedRevision: note.revision }))

    const [listed] = tagValue(await tags().list(t.viewer, t.workspace.slug, {}))

    expect(listed).toMatchObject({ id: hq.id, records: 1 })
  })

  it('refuses a viewer every change, and gives an outsider not_found', async () => {
    const t = await createRecordTeam(database.db, 'tags-roles')
    const hq = await create(t, 'HQ')
    const outsider = await recordCaller(database.db, 'tags-outsider')

    expect(refusalOf(await tags().create(t.viewer, t.workspace.slug, { name: 'Inventory' }))).toBe('forbidden')
    expect(refusalOf(await tags().rename(t.viewer, t.workspace.slug, hq.id, { name: 'People' }))).toBe('forbidden')
    expect(refusalOf(await tags().archive(t.viewer, t.workspace.slug, hq.id))).toBe('forbidden')
    expect(refusalOf(await tags().remove(t.viewer, t.workspace.slug, hq.id))).toBe('forbidden')

    expect(refusalOf(await tags().list(outsider, t.workspace.slug, {}))).toBe('not_found')
    expect(refusalOf(await tags().create(outsider, t.workspace.slug, { name: 'Inventory' }))).toBe('not_found')
    expect(refusalOf(await tags().list(t.viewer, 'no-such-workspace', {}))).toBe('not_found')
  })

  it('keeps workspaces apart: a tag in another workspace is not_found, and a name may repeat across them', async () => {
    const t = await createRecordTeam(database.db, 'tags-iso')
    const other = await createRecordTeam(database.db, 'tags-iso-other')
    const theirs = await create(other, 'HQ')

    // The same name in another workspace is a different tag.
    expect((await create(t, 'HQ')).id).not.toBe(theirs.id)
    expect(refusalOf(await tags().rename(t.editor, t.workspace.slug, theirs.id, { name: 'Mine now' }))).toBe('not_found')
    expect(refusalOf(await tags().archive(t.editor, t.workspace.slug, theirs.id))).toBe('not_found')
    expect(refusalOf(await tags().remove(t.editor, t.workspace.slug, theirs.id))).toBe('not_found')
    expect(refusalOf(await tags().rename(t.editor, other.workspace.slug, theirs.id, { name: 'Mine now' }))).toBe('not_found')
    expect(tagValue(await tags().list(other.viewer, other.workspace.slug, {})).map((view) => view.name)).toEqual(['HQ'])
  })

  it('refuses a name another tag has, ignoring case, on create and on rename, and allows changing a tag’s own case', async () => {
    const t = await createRecordTeam(database.db, 'tags-names')
    const library = await create(t, 'Library')
    const fleet = await create(t, 'Fleet')

    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, { name: 'LIBRARY' }))).toBe('tag_name_taken')
    expect(refusalOf(await tags().rename(t.editor, t.workspace.slug, fleet.id, { name: 'library' }))).toBe('tag_name_taken')
    expect(tagValue(await tags().rename(t.editor, t.workspace.slug, library.id, { name: 'LIBRARY' }))).toMatchObject({ name: 'LIBRARY' })

    // An archived tag keeps its name.
    tagValue(await tags().archive(t.editor, t.workspace.slug, fleet.id))
    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, { name: 'fleet' }))).toBe('tag_name_taken')
  })

  it('refuses a blank, overlong or malformed name, and an unknown input', async () => {
    const t = await createRecordTeam(database.db, 'tags-input')

    expect(await tags().create(t.editor, t.workspace.slug, { name: '   ' })).toMatchObject({ kind: 'refused', refusal: 'invalid_input', issues: [{ path: 'name' }] })
    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, { name: 'x'.repeat(81) }))).toBe('invalid_input')
    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, { name: 'a\u0000b' }))).toBe('invalid_input')
    // A variable, not a literal, so TypeScript lets the extra key through, as JSON from a caller would.
    const withParent = { name: 'Inventory', parent: 'x' }
    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, withParent))).toBe('invalid_input')
    expect(refusalOf(await tags().rename(t.editor, t.workspace.slug, 'no-such-tag', { name: 'Inventory' }))).toBe('not_found')
  })

  it('refuses a name with an invisible character, so a look-alike of another name cannot exist', async () => {
    const t = await createRecordTeam(database.db, 'tags-lookalike')
    await create(t, 'HQ')

    for (const lookalike of ['H\u200BQ', 'HQ\u202E', '\u2060HQ', 'H\tQ', 'H\u034FQ', 'H\u3164Q', 'HQ\uFE0F']) {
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
    expect(refusalOf(await tags().rename(t.editor, t.workspace.slug, composed.id, { name: 'H\u200BQ' }))).toBe('invalid_input')
  })

  it('stores spaces as single plain spaces, so a no-break space or a double space is the same name', async () => {
    const t = await createRecordTeam(database.db, 'tags-spaces')
    const signs = await create(t, 'Signs\u00A0and  wayfinding')

    expect(signs.name).toBe('Signs and wayfinding')
    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, { name: 'Signs and wayfinding' }))).toBe('tag_name_taken')
    expect(refusalOf(await tags().create(t.editor, t.workspace.slug, { name: 'signs  and\u2003wayfinding' }))).toBe('tag_name_taken')

    // A rename that only changes the spacing is no change after normalising: no audit entry.
    expect(tagValue(await tags().rename(t.editor, t.workspace.slug, signs.id, { name: 'Signs\u00A0and wayfinding' }))).toMatchObject({ updatedAt: signs.updatedAt })
    expect((await auditEntriesAbout(database.db, signs.id)).map((entry) => entry.action)).toEqual(['tag.created'])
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
    const hq = await create(t, 'hq')

    const same = tagValue(await tags().rename(t.editor, t.workspace.slug, hq.id, { name: '  hq ' }))
    expect(same).toMatchObject({ name: 'hq', updatedAt: hq.updatedAt })
    expect((await auditEntriesAbout(database.db, hq.id)).map((entry) => entry.action)).toEqual(['tag.created'])

    expect(tagValue(await tags().rename(t.editor, t.workspace.slug, hq.id, { name: 'HQ' }))).toMatchObject({ name: 'HQ' })
    expect((await auditEntriesAbout(database.db, hq.id)).map((entry) => entry.action)).toEqual(['tag.created', 'tag.renamed'])
  })

  it('refuses archiving an archived tag and restoring a current one', async () => {
    const t = await createRecordTeam(database.db, 'tags-states')
    const inventory = await create(t, 'Inventory')

    expect(refusalOf(await tags().restore(t.editor, t.workspace.slug, inventory.id))).toBe('not_archived')
    tagValue(await tags().archive(t.editor, t.workspace.slug, inventory.id))
    expect(refusalOf(await tags().archive(t.editor, t.workspace.slug, inventory.id))).toBe('already_archived')
  })

  it('refuses deleting a tag a record carries, archived or not, and deletes it once no record does', async () => {
    const t = await createRecordTeam(database.db, 'tags-in-use')
    const hq = await create(t, 'HQ')
    const records = testRecordService(database.db)
    const note = okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { tagIds: [hq.id] })))

    expect(refusalOf(await tags().remove(t.editor, t.workspace.slug, hq.id))).toBe('tag_in_use')
    tagValue(await tags().archive(t.editor, t.workspace.slug, hq.id))
    expect(refusalOf(await tags().remove(t.editor, t.workspace.slug, hq.id))).toBe('tag_in_use')

    okValue(await records.update(t.editor, t.workspace.slug, note.id, { expectedRevision: note.revision, changes: { tagIds: [] } }))

    expect(tagValue(await tags().remove(t.editor, t.workspace.slug, hq.id))).toBeNull()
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

    expect(refusalOf(await service.create(t.editor, t.workspace.slug, { name: 'Inventory' }))).toBe('forbidden')
    expect(tagValue(await tags().list(t.owner, t.workspace.slug, {}))).toEqual([])
  })

  it('refuses a delete when a record gained the tag after the first check', async () => {
    const t = await createRecordTeam(database.db, 'tags-delete-race')
    const hq = await create(t, 'HQ')
    const tagIt = async () => {
      okValue(await testRecordService(database.db).create(t.editor, t.workspace.slug, testNote(t, { tagIds: [hq.id] })))
    }
    const service = createTagService({ db: withStepBeforeTransaction(database.db, tagIt), registry: testRecordTypes, logger: silentLogger, now: () => new Date() })

    expect(refusalOf(await service.remove(t.editor, t.workspace.slug, hq.id))).toBe('tag_in_use')
  })

  it('changes nothing when the audit entry cannot be written', async () => {
    const t = await createRecordTeam(database.db, 'tags-rollback')
    const restore = await failAuditEntries(database.db, { workspaceId: t.workspace.id, action: 'tag.created' })

    try {
      await expect(tags().create(t.editor, t.workspace.slug, { name: 'Inventory' })).rejects.toThrow()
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
