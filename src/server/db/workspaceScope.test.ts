import { randomUUID } from 'node:crypto'

import { getTableColumns, getTableName, is } from 'drizzle-orm'
import { PgTable } from 'drizzle-orm/pg-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import * as schema from './schema/index.ts'
import { record, user, workspaceMember } from './schema/index.ts'
import { findReachableWorkspace, loadAccountWorkspaceScope, WORKSPACE_OWNED_TABLES, withinScope } from './workspaceScope.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

async function account(label: string): Promise<string> {
  const id = randomUUID()
  await database.db.insert(user).values({ id, name: label, email: `${label}-${id}@example.com` })
  return id
}

describe('the registry of workspace-owned tables', () => {
  it('lists every table in the schema with a workspace_id column, and no other', () => {
    // Columns are named by their key and mapped to snake_case by the client's
    // casing setting, so the key `workspaceId` is the `workspace_id` column.
    const withWorkspaceId = Object.values(schema)
      .filter((value) => is(value, PgTable))
      .filter((table) => Object.keys(getTableColumns(table)).includes('workspaceId'))
      .map((table) => getTableName(table))
      .sort()

    expect(withWorkspaceId.length).toBeGreaterThan(0)
    expect(WORKSPACE_OWNED_TABLES.map((table) => getTableName(table)).sort()).toEqual(withWorkspaceId)
  })
})

describe('loadWorkspaceScope and withinScope', () => {
  it('reaches only the workspaces the account is a member of, with its role', async () => {
    const mine = await createTestWorkspace(database.db, 'mine')
    const theirs = await createTestWorkspace(database.db, 'theirs')
    const me = await account('me')
    const them = await account('them')
    const mineOwner = await account('mine-owner')
    // A workspace with members must have an owner (migration 0003).
    await addMembership(database.db, mine.id, mineOwner, 'owner')
    await addMembership(database.db, mine.id, me, 'editor')
    await addMembership(database.db, theirs.id, them, 'owner')

    const scope = await loadAccountWorkspaceScope(database.db, me)

    expect(scope.workspaces).toEqual([{ id: mine.id, slug: mine.slug, name: mine.name, role: 'editor' }])
    expect(findReachableWorkspace(scope, mine.slug)?.role).toBe('editor')
    expect(findReachableWorkspace(scope, theirs.slug)).toBeNull()
    expect(findReachableWorkspace(scope, 'no-such-workspace')).toBeNull()

    const visible = await database.db.select({ userId: workspaceMember.userId }).from(workspaceMember).where(withinScope(scope, workspaceMember))
    expect(visible.map((row) => row.userId).sort()).toEqual([me, mineOwner].sort())

    const asked = await database.db
      .select({ userId: workspaceMember.userId })
      .from(workspaceMember)
      .where(withinScope(scope, workspaceMember, theirs.id))
    expect(asked).toEqual([])
  })

  it('matches nothing for an account in no workspace', async () => {
    const nobody = await loadAccountWorkspaceScope(database.db, await account('nobody'))

    expect(nobody.workspaces).toEqual([])
    expect(await database.db.select().from(workspaceMember).where(withinScope(nobody, workspaceMember))).toEqual([])
  })

  it('refuses to read records through a scope loaded without the editor-only statuses', async () => {
    const scope = await loadAccountWorkspaceScope(database.db, await account('no-statuses'))

    expect(() => withinScope(scope, record)).toThrow(/editor-only statuses/u)
    expect(() => withinScope({ ...scope, editorOnlyStatuses: [] }, record)).not.toThrow()
  })
})
