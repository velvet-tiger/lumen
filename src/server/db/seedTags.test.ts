import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { auditEntriesIn, failAuditEntries } from '../testing/audit.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { fixtureInstance } from '../testing/fixtureInstance/instance.ts'
import { createTestWorkspace } from '../testing/workspaces.ts'
import { tag } from './schema/index.ts'
import { describeTagSeedOutcomes, seedTags } from './seedTags.ts'

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

/** The workspace's tags, sorted here rather than in the database, whose collation may differ. */
async function tagsIn(workspaceId: string) {
  const rows = await database.db
    .select({ name: tag.name, archived: sql<boolean>`${tag.archivedAt} is not null` })
    .from(tag)
    .where(eq(tag.workspaceId, workspaceId))

  return rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

describe('seedTags', () => {
  it('gives each workspace the starter tags, each with an operator audit entry, and is safe to run again', async () => {
    const first = await createTestWorkspace(database.db, 'seed-tags-a')
    const second = await createTestWorkspace(database.db, 'seed-tags-b')

    const outcomes = await seedTags(database.db, [first.slug, second.slug], fixtureInstance.settings.starterTags)

    expect(outcomes).toEqual([
      { slug: first.slug, created: [...fixtureInstance.settings.starterTags], missing: false },
      { slug: second.slug, created: [...fixtureInstance.settings.starterTags], missing: false },
    ])
    expect((await tagsIn(first.id)).map((row) => row.name)).toEqual([...fixtureInstance.settings.starterTags].sort())

    const entries = await auditEntriesIn(database.db, first.id)
    expect(entries).toHaveLength(fixtureInstance.settings.starterTags.length)
    for (const entry of entries) {
      // Ids only: the name stays out of the log (decision 40).
      expect(entry).toMatchObject({ action: 'tag.created', actorKind: 'operator', surface: 'cli', targetType: 'tag', details: {} })
    }

    const again = await seedTags(database.db, [first.slug, second.slug], fixtureInstance.settings.starterTags)

    expect(again.every((outcome) => outcome.created.length === 0)).toBe(true)
    expect(await auditEntriesIn(database.db, first.id)).toHaveLength(fixtureInstance.settings.starterTags.length)
    expect(describeTagSeedOutcomes(again)).toContain(`Workspace ${first.slug} has every starter tag. Nothing changed.`)
  })

  it('leaves an archived starter tag, and one written in another case, as they are', async () => {
    const target = await createTestWorkspace(database.db, 'seed-tags-kept')
    await seedTags(database.db, [target.slug], ['HQ'])
    await database.db.update(tag).set({ archivedAt: new Date() }).where(eq(tag.workspaceId, target.id))
    await database.db.insert(tag).values({ id: `inventory-${target.id}`, workspaceId: target.id, name: 'inventory' })

    const [outcome] = await seedTags(database.db, [target.slug], ['HQ', 'Inventory', 'Library'])

    expect(outcome?.created).toEqual(['Library'])
    expect(await tagsIn(target.id)).toEqual([
      { name: 'HQ', archived: true },
      { name: 'Library', archived: false },
      { name: 'inventory', archived: false },
    ])
  })

  it('skips a workspace that does not exist', async () => {
    const outcomes = await seedTags(database.db, ['no-such-workspace-for-tags'], fixtureInstance.settings.starterTags)

    expect(outcomes).toEqual([{ slug: 'no-such-workspace-for-tags', created: [], missing: true }])
    expect(describeTagSeedOutcomes(outcomes)).toBe('Workspace no-such-workspace-for-tags does not exist. No tags seeded there.')
  })

  it('creates none of a workspace’s tags when an audit entry cannot be written', async () => {
    const target = await createTestWorkspace(database.db, 'seed-tags-rollback')
    const restore = await failAuditEntries(database.db, { workspaceId: target.id, action: 'tag.created' })

    try {
      await expect(seedTags(database.db, [target.slug], fixtureInstance.settings.starterTags)).rejects.toThrow()
    } finally {
      await restore()
    }

    expect(await tagsIn(target.id)).toEqual([])
  })
})
