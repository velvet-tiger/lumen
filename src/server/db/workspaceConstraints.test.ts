import { randomUUID } from 'node:crypto'

import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'
import { user, workspace, workspaceInvitation, workspaceMember } from './schema/index.ts'
import { classifyWorkspaceConstraint } from './workspaceConstraints.ts'

/** The database rules on the workspace tables, and what each violation means to a caller. */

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

/** The refusal a write maps to. A write that succeeds fails the test. */
async function refusalOf(write: () => Promise<unknown>): Promise<string | null> {
  try {
    await write()
  } catch (error: unknown) {
    return classifyWorkspaceConstraint(error)
  }

  throw new Error('The write succeeded, but the test expected the database to refuse it')
}

describe('workspace constraints', () => {
  it('maps a second membership of the same account to already_member', async () => {
    const target = await createTestWorkspace(database.db, 'twice')
    const owner = await account('owner')
    await addMembership(database.db, target.id, owner, 'owner')

    expect(await refusalOf(() => addMembership(database.db, target.id, owner, 'editor'))).toBe('already_member')
  })

  it('maps a second pending invitation for one address to already_invited', async () => {
    const target = await createTestWorkspace(database.db, 'pending-twice')
    const invitation = { workspaceId: target.id, email: 'twice@example.com', role: 'viewer', expiresAt: new Date(Date.now() + 60_000) }
    await database.db.insert(workspaceInvitation).values({ id: randomUUID(), ...invitation })

    expect(await refusalOf(() => database.db.insert(workspaceInvitation).values({ id: randomUUID(), ...invitation }))).toBe('already_invited')

    // A cancelled one does not count.
    await database.db.update(workspaceInvitation).set({ status: 'canceled' }).where(eq(workspaceInvitation.workspaceId, target.id))
    await database.db.insert(workspaceInvitation).values({ id: randomUUID(), ...invitation })
  })

  it('refuses a slug the URLs could not carry', async () => {
    for (const slug of ['Upper', 'two--hyphens', '-leading', 'has space', '']) {
      await expect(database.db.insert(workspace).values({ id: randomUUID(), slug, name: 'Bad' }), slug).rejects.toThrow()
    }
  })

  it('refuses to leave a workspace with members but no owner', async () => {
    const target = await createTestWorkspace(database.db, 'ownerless')
    const owner = await account('sole-owner')
    const viewer = await account('viewer')

    expect(await refusalOf(() => addMembership(database.db, target.id, viewer, 'viewer'))).toBe('last_owner')

    await addMembership(database.db, target.id, owner, 'owner')
    await addMembership(database.db, target.id, viewer, 'viewer')

    expect(await refusalOf(() => database.db.update(workspaceMember).set({ role: 'editor' }).where(eq(workspaceMember.userId, owner)))).toBe('last_owner')
    expect(await refusalOf(() => database.db.delete(workspaceMember).where(eq(workspaceMember.userId, owner)))).toBe('last_owner')

    // Deleting the sole owner's account would cascade to their membership, so it is refused too.
    expect(await refusalOf(() => database.db.delete(user).where(eq(user.id, owner)))).toBe('last_owner')
    expect(await database.db.select({ id: user.id }).from(user).where(eq(user.id, owner))).toHaveLength(1)
  })

  it('refuses to lose the last owner even when a temporary table called workspace_member names an owner (migration 0017)', async () => {
    const target = await createTestWorkspace(database.db, 'temp-owner')
    const owner = await account('temp-owner')
    const viewer = await account('temp-viewer')
    await addMembership(database.db, target.id, owner, 'owner')
    await addMembership(database.db, target.id, viewer, 'viewer')

    // One connection, as a temporary table is its session's only. The trigger is made immediate so it runs while the
    // table exists; it is dropped with the transaction either way.
    const refusal = await refusalOf(() =>
      database.db.transaction(async (tx) => {
        await tx.execute(sql`create temporary table workspace_member (workspace_id text, role text) on commit drop`)
        await tx.execute(sql`insert into pg_temp.workspace_member values (${target.id}, 'owner')`)
        await tx.execute(sql`set constraints workspace_member_owner_required immediate`)
        // Named in full: the temporary table now comes first on this session's path.
        await tx.execute(sql`update public.workspace_member set role = 'editor' where user_id = ${owner}`)
      }),
    )

    expect(refusal).toBe('last_owner')
    const [kept] = await database.db.select({ role: workspaceMember.role }).from(workspaceMember).where(eq(workspaceMember.userId, owner))
    expect(kept?.role).toBe('owner')
  })

  it('runs the owner trigger with a fixed search path, naming its tables in full (migration 0017)', async () => {
    const [row] = await database.db.execute<{ config: string[] | null; source: string }>(
      sql`select proconfig as config, prosrc as source from pg_proc where proname = 'workspace_member_owner_required'`,
    )

    expect(row?.config).toEqual(['search_path=public, pg_temp'])
    expect(row?.source).toContain('FROM public.workspace WHERE')
    expect(row?.source).not.toMatch(/FROM workspace_member\b/u)
  })

  it('lets the last members go together, and a workspace be deleted with its members', async () => {
    const target = await createTestWorkspace(database.db, 'emptied')
    const owner = await account('owner')
    const viewer = await account('viewer')
    await addMembership(database.db, target.id, owner, 'owner')
    await addMembership(database.db, target.id, viewer, 'viewer')

    await database.db.transaction(async (tx) => {
      await tx.delete(workspaceMember).where(eq(workspaceMember.userId, viewer))
      await tx.delete(workspaceMember).where(eq(workspaceMember.userId, owner))
    })

    const other = await createTestWorkspace(database.db, 'deleted')
    await addMembership(database.db, other.id, owner, 'owner')
    await addMembership(database.db, other.id, viewer, 'viewer')
    await database.db.delete(workspace).where(eq(workspace.id, other.id))

    expect(await database.db.select().from(workspaceMember).where(eq(workspaceMember.workspaceId, other.id))).toEqual([])
  })
})
