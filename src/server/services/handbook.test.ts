import { randomUUID } from 'node:crypto'

import { asc, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { insertExternalRef } from '../db/externalRefWrites.ts'
import { pageTree, recordRevision } from '../db/schema/index.ts'
import { RECORD_TYPES } from '../records/registry.ts'
import { SORT_KEY_MAX_CHARACTERS } from '../records/sortKeys.ts'
import { auditEntriesAbout, failAuditEntries } from '../testing/audit.ts'
import { uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordingLogger, silentLogger } from '../testing/logger.ts'
import { okValue, recordCaller, withStepBeforeTransaction } from '../testing/records.ts'
import { addMembership, createTestWorkspace, ensureDirectoryWorkspace } from '../testing/workspaces.ts'
import type { TestWorkspace } from '../testing/workspaces.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { createHandbookService } from './handbook.ts'
import type { HandbookMoveOutcome, HandbookPage, HandbookService } from './handbook.ts'
import { createRecordService } from './records.ts'
import type { CreateRecordInput, RecordService, RecordView } from './records.ts'
import { createTagService } from './tags.ts'
import type { AccountRecordCaller } from '../testing/records.ts'

/**
 * The handbook end to end, with the production registry against real
 * Postgres (VEL-533): placing a new Page, reading the tree, and moving Pages,
 * with the refusals, the audit entry and concurrent moves.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

function records(): RecordService {
  return createRecordService({ db: database.db, registry: RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

function handbook(logger = silentLogger): HandbookService {
  return createHandbookService({ db: database.db, registry: RECORD_TYPES, logger, now: () => new Date() })
}

async function member(workspace: TestWorkspace, label: string, role: WorkspaceRole): Promise<AccountRecordCaller> {
  const caller = await recordCaller(database.db, label)

  await addMembership(database.db, workspace.id, caller.actor.account.id, role)
  return caller
}

interface HandbookWorld {
  readonly workspace: TestWorkspace
  readonly editor: AccountRecordCaller
  readonly viewer: AccountRecordCaller
  readonly person: RecordView
}

async function world(label: string): Promise<HandbookWorld> {
  const workspace = await createTestWorkspace(database.db, `${label}-ws`)
  await member(workspace, `${label}-owner`, 'owner')
  const editor = await member(workspace, `${label}-editor`, 'editor')
  const viewer = await member(workspace, `${label}-viewer`, 'viewer')
  const directory = await ensureDirectoryWorkspace(database.db)
  const directoryOwner = await member(directory, `${label}-directory-owner`, 'owner')
  const person = okValue(
    await records().create(directoryOwner, directory.slug, {
      type: 'person',
      title: 'Robin Writer',
      slug: `person-${randomUUID()}`,
      status: 'active',
      body: '',
      fields: { email: uniqueEmail(`${label}-person`) },
      classification: 'personal_information',
    }),
  )

  return { workspace, editor, viewer, person }
}

function page(w: HandbookWorld, title: string, overrides: Partial<CreateRecordInput> = {}): CreateRecordInput {
  return { type: 'page', title, status: 'published', ownerId: w.person.id, body: `# ${title}`, fields: {}, classification: 'internal', ...overrides }
}

async function createPage(w: HandbookWorld, title: string, overrides: Partial<CreateRecordInput> = {}): Promise<RecordView> {
  return okValue(await records().create(w.editor, w.workspace.slug, page(w, title, overrides)))
}

async function tree(w: HandbookWorld, caller: AccountRecordCaller = w.editor): Promise<readonly HandbookPage[]> {
  return okValue(await handbook().readTree(caller, w.workspace.slug, {})).pages
}

/** Each Page's title and its parent's title, in tree order. */
async function shape(w: HandbookWorld, caller: AccountRecordCaller = w.editor): Promise<readonly (readonly [string, string | null])[]> {
  const pages = await tree(w, caller)
  const titles = new Map(pages.map((p) => [p.id, p.title]))

  return pages.map((p) => [p.title, p.parentId === null ? null : (titles.get(p.parentId) ?? '?')] as const)
}

async function revisionOf(w: HandbookWorld, id: string): Promise<number> {
  return okValue(await records().get(w.editor, w.workspace.slug, id)).revision
}

async function move(w: HandbookWorld, id: string, parentId: string | null, beforeId: string | null = null, caller = w.editor): Promise<HandbookMoveOutcome> {
  return handbook().move(caller, w.workspace.slug, id, { expectedRevision: await revisionOf(w, id), parentId, beforeId })
}

/** The stored sort keys under one parent, in their order. */
async function keysUnder(parentId: string): Promise<readonly { readonly id: string; readonly sortKey: string }[]> {
  return database.db
    .select({ id: pageTree.recordId, sortKey: pageTree.sortKey })
    .from(pageTree)
    .where(eq(pageTree.parentId, parentId))
    .orderBy(asc(sql`${pageTree.sortKey} collate "C"`))
}

function refusalOf(outcome: { readonly kind: string; readonly refusal?: string }): string {
  return outcome.kind === 'refused' ? (outcome.refusal ?? '?') : outcome.kind
}

describe('placing a new page', () => {
  it('puts a page last at the top, or last under its parent', async () => {
    const w = await world('hb-place')
    const leave = await createPage(w, 'Leave')
    const inventory = await createPage(w, 'Inventory')
    await createPage(w, 'Annual leave', { parentId: leave.id })
    await createPage(w, 'Sick leave', { parentId: leave.id })

    expect(await shape(w)).toEqual([
      ['Leave', null],
      ['Annual leave', 'Leave'],
      ['Sick leave', 'Leave'],
      ['Inventory', null],
    ])
    expect(inventory.type).toBe('page')
  })

  it('gives every page exactly one place in the tree', async () => {
    const w = await world('hb-one-row')
    const created = await createPage(w, 'Onboarding')

    expect(await database.db.select().from(pageTree).where(eq(pageTree.recordId, created.id))).toHaveLength(1)
  })

  it('refuses a parent for any other type, and a parent that is not a current page in the workspace', async () => {
    const w = await world('hb-bad-parent')
    const other = await world('hb-bad-parent-other')
    const there = await createPage(other, 'Elsewhere')
    const archived = await createPage(w, 'Old')
    okValue(await records().archive(w.editor, w.workspace.slug, archived.id, { expectedRevision: archived.revision }))
    const system = okValue(
      await records().create(w.editor, w.workspace.slug, { type: 'system', title: 'Lumen', status: 'live', ownerId: w.person.id, body: '', fields: {}, classification: 'internal' }),
    )
    const create = (parentId: string) => records().create(w.editor, w.workspace.slug, page(w, `Child ${randomUUID()}`, { parentId }))

    expect(refusalOf(await records().create(w.editor, w.workspace.slug, { ...page(w, 'S'), type: 'system', fields: {}, parentId: null }))).toBe('invalid_input')
    expect(refusalOf(await create(system.id))).toBe('invalid_parent')
    expect(refusalOf(await create(there.id))).toBe('invalid_parent')
    expect(refusalOf(await create(archived.id))).toBe('invalid_parent')
    expect(refusalOf(await create(randomUUID()))).toBe('invalid_parent')
  })

  it('needs a body, on create and when the body changes', async () => {
    const w = await world('hb-body')

    expect(refusalOf(await records().create(w.editor, w.workspace.slug, page(w, 'Empty', { body: '  \n ' })))).toBe('body_required')
    const created = await createPage(w, 'Full')
    const update = (changes: { body?: string; title?: string }) =>
      records().update(w.editor, w.workspace.slug, created.id, { expectedRevision: created.revision, changes })

    expect(refusalOf(await update({ body: '' }))).toBe('body_required')
    expect((await update({ title: 'Still full' })).kind).toBe('ok')
  })

  it('refuses to hard-delete a page that is still a parent, and deletes it once its children have moved', async () => {
    const w = await world('hb-delete')
    const admin = await recordCaller(database.db, 'hb-delete-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    const parent = await createPage(w, 'Parent')
    const child = await createPage(w, 'Child', { parentId: parent.id })
    const archived = okValue(await records().archive(w.editor, w.workspace.slug, parent.id, { expectedRevision: parent.revision }))

    expect(refusalOf(await records().hardDelete(admin, parent.id, { expectedRevision: archived.revision }))).toBe('page_has_children')
    okValue(await move(w, child.id, null))
    expect((await records().hardDelete(admin, parent.id, { expectedRevision: archived.revision })).kind).toBe('ok')
    expect(await database.db.select().from(pageTree).where(eq(pageTree.recordId, parent.id))).toEqual([])
  })
})

describe('reading the tree', () => {
  it('shows an archived page’s current children at the top, marked detached, and the archived page on request', async () => {
    const w = await world('hb-archived')
    const parent = await createPage(w, 'Parent')
    await createPage(w, 'Child', { parentId: parent.id })
    await createPage(w, 'Other')
    okValue(await records().archive(w.editor, w.workspace.slug, parent.id, { expectedRevision: parent.revision }))

    const pages = await tree(w)
    expect(pages.map((p) => [p.title, p.parentId, p.detached])).toEqual([
      ['Other', null, false],
      ['Child', null, true],
    ])

    const withArchived = okValue(await handbook().readTree(w.editor, w.workspace.slug, { includeArchived: true })).pages
    expect(withArchived.map((p) => [p.title, p.archived, p.parentId === null])).toEqual([
      ['Parent', true, true],
      ['Child', false, false],
      ['Other', false, true],
    ])
  })

  it('gives the pages with one tag as a flat list by title', async () => {
    const w = await world('hb-tag')
    const tags = createTagService({ db: database.db, registry: RECORD_TYPES, logger: silentLogger, now: () => new Date() })
    const tagId = okValue(await tags.create(w.editor, w.workspace.slug, { name: 'HQ' })).id
    const leave = await createPage(w, 'Leave', { tagIds: [tagId] })
    await createPage(w, 'Annual leave', { parentId: leave.id, tagIds: [tagId] })
    await createPage(w, 'Inventory')

    const tagged = okValue(await handbook().readTree(w.editor, w.workspace.slug, { tag: tagId })).pages
    expect(tagged.map((p) => p.title)).toEqual(['Annual leave', 'Leave'])
    expect(tagged[0]?.tags.map((t) => t.name)).toEqual(['HQ'])
    expect(okValue(await handbook().readTree(w.editor, w.workspace.slug, { tag: randomUUID() })).pages).toEqual([])
  })

  it('is not found in a workspace the caller cannot reach', async () => {
    const w = await world('hb-reach')
    const stranger = await recordCaller(database.db, 'hb-reach-stranger')

    expect(refusalOf(await handbook().readTree(stranger, w.workspace.slug, {}))).toBe('not_found')
  })
})

describe('moving a page', () => {
  it('reorders siblings, moves under another page and back to the top, with a new revision each time', async () => {
    const w = await world('hb-move')
    const a = await createPage(w, 'A')
    const b = await createPage(w, 'B')
    const c = await createPage(w, 'C')

    const moved = okValue(await move(w, c.id, null, a.id))
    expect(moved.revision).toBe(c.revision + 1)
    expect((await shape(w)).map(([title]) => title)).toEqual(['C', 'A', 'B'])

    okValue(await move(w, a.id, b.id))
    expect(await shape(w)).toEqual([
      ['C', null],
      ['B', null],
      ['A', 'B'],
    ])

    okValue(await move(w, a.id, null, c.id))
    expect((await shape(w)).map(([title]) => title)).toEqual(['A', 'C', 'B'])
  })

  it('carries the page’s external references into the revision the move makes', async () => {
    const w = await world('hb-move-refs')
    const a = await createPage(w, 'A')
    const b = await createPage(w, 'B')
    const now = new Date()
    await insertExternalRef(database.db, {
      id: randomUUID(),
      recordId: b.id,
      workspaceId: w.workspace.id,
      provider: 'kelpie',
      objectType: 'company',
      externalId: 'com_HANDBOOK',
      source: 'kelpie-ws-handbook',
      displayName: 'Acme Hosting',
      summary: null,
      url: 'https://au.kelpiecrm.com/companies/com_HANDBOOK',
      goneAt: null,
      refreshedAt: now,
      createdAt: now,
      createdBy: null,
    })

    const moved = okValue(await move(w, b.id, a.id))

    const [revision] = await database.db.select().from(recordRevision).where(sql`${recordRevision.recordId} = ${b.id} and ${recordRevision.revision} = ${moved.revision}`)
    expect(revision?.externalRefs).toEqual([{ provider: 'kelpie', objectType: 'company', externalId: 'com_HANDBOOK', displayName: 'Acme Hosting' }])
  })

  it('records the move with ids only, in the same transaction', async () => {
    const w = await world('hb-audit')
    const parent = await createPage(w, 'Secret parent title')
    const child = await createPage(w, 'Secret child title')
    const { logger, lines } = createRecordingLogger()
    const moved = handbook(logger).move(w.editor, w.workspace.slug, child.id, { expectedRevision: child.revision, parentId: parent.id })
    okValue(await moved)

    const entries = (await auditEntriesAbout(database.db, child.id)).filter((entry) => entry.action === 'page.moved')
    expect(entries.map((entry) => entry.details)).toEqual([{ revision: child.revision + 1, fromParentId: null, toParentId: parent.id }])
    expect(JSON.stringify(entries)).not.toContain('Secret')
    expect(JSON.stringify(lines)).not.toContain('Secret')
  })

  it('changes nothing when the audit entry cannot be written', async () => {
    const w = await world('hb-rollback')
    const parent = await createPage(w, 'Parent')
    const child = await createPage(w, 'Child')
    const restore = await failAuditEntries(database.db, { targetId: child.id, action: 'page.moved' })

    try {
      await expect(handbook().move(w.editor, w.workspace.slug, child.id, { expectedRevision: child.revision, parentId: parent.id })).rejects.toThrow()
    } finally {
      await restore()
    }

    expect(await revisionOf(w, child.id)).toBe(child.revision)
    expect((await shape(w)).find(([title]) => title === 'Child')).toEqual(['Child', null])
  })

  it('refuses a loop: a page under itself or under one of its own descendants', async () => {
    const w = await world('hb-cycle')
    const top = await createPage(w, 'Top')
    const middle = await createPage(w, 'Middle', { parentId: top.id })
    const bottom = await createPage(w, 'Bottom', { parentId: middle.id })

    expect(refusalOf(await move(w, top.id, top.id))).toBe('page_cycle')
    expect(refusalOf(await move(w, top.id, bottom.id))).toBe('page_cycle')
    expect(refusalOf(await move(w, middle.id, bottom.id))).toBe('page_cycle')
  })

  it('refuses a parent that is not a page in the workspace, and a sibling that is not under the new parent', async () => {
    const w = await world('hb-move-parent')
    const other = await world('hb-move-parent-other')
    const there = await createPage(other, 'Elsewhere')
    const a = await createPage(w, 'A')
    const b = await createPage(w, 'B')
    const system = okValue(
      await records().create(w.editor, w.workspace.slug, { type: 'system', title: 'Lumen', status: 'live', ownerId: w.person.id, body: '', fields: {}, classification: 'internal' }),
    )

    expect(refusalOf(await move(w, a.id, there.id))).toBe('invalid_parent')
    expect(refusalOf(await move(w, a.id, system.id))).toBe('invalid_parent')
    expect(refusalOf(await move(w, a.id, b.id, b.id))).toBe('invalid_input')
    expect(refusalOf(await move(w, a.id, null, a.id))).toBe('invalid_input')
    expect(refusalOf(await handbook().move(w.editor, w.workspace.slug, system.id, { expectedRevision: system.revision, parentId: null }))).toBe('not_found')
  })

  it('answers stale with the page as it is now, forbidden to a viewer, and not found to a stranger', async () => {
    const w = await world('hb-move-refusals')
    const a = await createPage(w, 'A')
    const stranger = await recordCaller(database.db, 'hb-move-stranger')
    const stale = await handbook().move(w.editor, w.workspace.slug, a.id, { expectedRevision: a.revision + 5, parentId: null })

    expect(stale.kind === 'stale' ? stale.current.revision : null).toBe(a.revision)
    expect(refusalOf(await move(w, a.id, null, null, w.viewer))).toBe('forbidden')
    expect(refusalOf(await move(w, a.id, null, null, stranger))).toBe('not_found')
  })

  it('refuses to move an archived page, or under an archived page', async () => {
    const w = await world('hb-move-archived')
    const a = await createPage(w, 'A')
    const b = await createPage(w, 'B')
    okValue(await records().archive(w.editor, w.workspace.slug, b.id, { expectedRevision: b.revision }))

    expect(refusalOf(await move(w, a.id, b.id))).toBe('archived')
    expect(refusalOf(await handbook().move(w.editor, w.workspace.slug, b.id, { expectedRevision: b.revision + 1, parentId: null }))).toBe('archived')
  })

  it('keeps a valid tree when two moves that would make a loop run at once', async () => {
    const w = await world('hb-concurrent')
    const a = await createPage(w, 'A')
    const b = await createPage(w, 'B')

    const outcomes = await Promise.all([move(w, a.id, b.id), move(w, b.id, a.id)])

    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['ok', 'refused'])
    expect(outcomes.map(refusalOf)).toContain('page_cycle')
    const pages = await tree(w)
    expect(pages.filter((p) => p.parentId === null)).toHaveLength(1)
    expect(pages).toHaveLength(2)
  })

  it('keeps siblings in order when many moves run at once', async () => {
    const w = await world('hb-concurrent-order')
    const pages = await Promise.all(['1', '2', '3', '4', '5'].map((title) => createPage(w, title)))
    const target = await createPage(w, 'Target')

    await Promise.all(pages.map(async (p) => okValue(await move(w, p.id, target.id))))

    const children = (await tree(w)).filter((p) => p.parentId === target.id)
    expect(children).toHaveLength(5)
    expect(new Set(children.map((p) => p.id)).size).toBe(5)
    const keys = (await keysUnder(target.id)).map((row) => row.sortKey)
    expect(new Set(keys).size).toBe(5)
    expect(keys.every((key, index) => index === 0 || (keys[index - 1] ?? '') < key)).toBe(true)
  })

  it('reorders the children of an archived page, refuses a move in from elsewhere, and answers stale with the page detached', async () => {
    const w = await world('hb-archived-reorder')
    const parent = await createPage(w, 'Parent')
    const first = await createPage(w, 'First', { parentId: parent.id })
    const second = await createPage(w, 'Second', { parentId: parent.id })
    const outside = await createPage(w, 'Outside')
    okValue(await records().archive(w.editor, w.workspace.slug, parent.id, { expectedRevision: parent.revision }))

    okValue(await move(w, second.id, parent.id, first.id))
    expect((await keysUnder(parent.id)).map((row) => row.id)).toEqual([second.id, first.id])
    expect(refusalOf(await move(w, outside.id, parent.id))).toBe('archived')

    const stale = await handbook().move(w.editor, w.workspace.slug, first.id, { expectedRevision: first.revision + 9, parentId: parent.id })
    expect(stale.kind === 'stale' ? [stale.current.parentId, stale.current.detached] : null).toEqual([null, true])
  })

  it('changes no row and answers stale when another move lands between its checks and its transaction', async () => {
    const w = await world('hb-stale-interleave')
    const a = await createPage(w, 'A')
    const other = await createPage(w, 'Other')
    const before = await database.db.select().from(pageTree).where(eq(pageTree.recordId, a.id))
    let interleaved: readonly (typeof pageTree.$inferSelect)[] = []
    const service = createHandbookService({
      db: withStepBeforeTransaction(database.db, async () => {
        okValue(await move(w, a.id, other.id))
        interleaved = await database.db.select().from(pageTree).where(eq(pageTree.recordId, a.id))
      }),
      registry: RECORD_TYPES,
      logger: silentLogger,
      now: () => new Date(),
    })

    const stale = await service.move(w.editor, w.workspace.slug, a.id, { expectedRevision: a.revision, parentId: null, beforeId: other.id })

    expect(stale.kind === 'stale' ? [stale.current.revision, stale.current.parentId] : stale).toEqual([a.revision + 1, other.id])
    expect(interleaved.map((row) => row.parentId)).toEqual([other.id])
    expect(await database.db.select().from(pageTree).where(eq(pageTree.recordId, a.id))).toEqual(interleaved)
    expect(before.map((row) => row.parentId)).toEqual([null])
    expect((await auditEntriesAbout(database.db, a.id)).filter((entry) => entry.action === 'page.moved')).toHaveLength(1)
  })

  it('leaves every key as it was when a stale move would have renumbered the siblings', async () => {
    const w = await world('hb-stale-renumber')
    const parent = await createPage(w, 'Parent')
    const [a, b, p] = [await createPage(w, 'A', { parentId: parent.id }), await createPage(w, 'B', { parentId: parent.id }), await createPage(w, 'P', { parentId: parent.id })]
    const nearCap = (last: string) => `${'0'.repeat(SORT_KEY_MAX_CHARACTERS - 1)}${last}`
    await database.db.update(pageTree).set({ sortKey: nearCap('1') }).where(eq(pageTree.recordId, a.id))
    await database.db.update(pageTree).set({ sortKey: nearCap('2') }).where(eq(pageTree.recordId, b.id))
    const keysBefore = await keysUnder(parent.id)
    const service = createHandbookService({
      db: withStepBeforeTransaction(database.db, async () => {
        okValue(await records().update(w.editor, w.workspace.slug, p.id, { expectedRevision: p.revision, changes: { title: 'P, renamed' } }))
      }),
      registry: RECORD_TYPES,
      logger: silentLogger,
      now: () => new Date(),
    })

    const stale = await service.move(w.editor, w.workspace.slug, p.id, { expectedRevision: p.revision, parentId: parent.id, beforeId: a.id })

    expect(stale.kind).toBe('stale')
    expect(await keysUnder(parent.id)).toEqual(keysBefore)
  })

  it('renumbers past the cap when a fresh key equals the moved page’s old key', async () => {
    const w = await world('hb-renumber-clash')
    const parent = await createPage(w, 'Parent')
    const [a, b, p] = [await createPage(w, 'A', { parentId: parent.id }), await createPage(w, 'B', { parentId: parent.id }), await createPage(w, 'P', { parentId: parent.id })]
    const nearCap = (last: string) => `${'0'.repeat(SORT_KEY_MAX_CHARACTERS - 1)}${last}`
    await database.db.update(pageTree).set({ sortKey: nearCap('1') }).where(eq(pageTree.recordId, a.id))
    await database.db.update(pageTree).set({ sortKey: nearCap('2') }).where(eq(pageTree.recordId, b.id))
    // evenSortKeys(3) gives 9, i and r, so A's fresh key is P's old one.
    await database.db.update(pageTree).set({ sortKey: 'i' }).where(eq(pageTree.recordId, p.id))

    okValue(await move(w, p.id, parent.id, a.id))

    expect((await keysUnder(parent.id)).map((row) => [row.id, row.sortKey])).toEqual([
      [p.id, '9'],
      [a.id, 'i'],
      [b.id, 'r'],
    ])
  })

  it('gives the siblings fresh keys, in the same order and without new revisions, when a key would grow past the cap', async () => {
    const w = await world('hb-renumber')
    const parent = await createPage(w, 'Parent')
    const [a, b, c] = [await createPage(w, 'A', { parentId: parent.id }), await createPage(w, 'B', { parentId: parent.id }), await createPage(w, 'C', { parentId: parent.id })]
    const nearCap = (last: string) => `${'0'.repeat(SORT_KEY_MAX_CHARACTERS - 1)}${last}`
    await database.db.update(pageTree).set({ sortKey: nearCap('1') }).where(eq(pageTree.recordId, a.id))
    await database.db.update(pageTree).set({ sortKey: nearCap('2') }).where(eq(pageTree.recordId, b.id))

    okValue(await move(w, c.id, parent.id, b.id))

    const after = await keysUnder(parent.id)
    expect(after.map((row) => row.id)).toEqual([a.id, c.id, b.id])
    expect(after.every((row) => row.sortKey.length <= 3)).toBe(true)
    expect(await revisionOf(w, a.id)).toBe(a.revision)
    expect(await revisionOf(w, b.id)).toBe(b.revision)
  })
})
