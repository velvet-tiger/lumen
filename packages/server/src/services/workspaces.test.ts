import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { WorkspaceChanges } from '../auth/createAuth.ts'
import { user, workspaceMember } from '../db/schema/index.ts'
import { createTestAuth, testAuthConfig, uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { fixtureInstance } from '../testing/fixtureInstance/instance.ts'
import { createRecordingLogger, silentLogger } from '../testing/logger.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'
import { createWorkspaceService, describeGrantRoleOutcome } from './workspaces.ts'

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

function service(changes?: WorkspaceChanges) {
  const { logger, lines } = createRecordingLogger()
  const workspaces = createWorkspaceService({
    db: database.db,
    changes: changes ?? createTestAuth(database.db, logger).workspaces,
    logger,
    allowedDomains: testAuthConfig.allowedDomains,
    now: () => new Date(),
  })

  return { workspaces, lines }
}

async function account(): Promise<{ readonly id: string; readonly email: string }> {
  const created = { id: randomUUID(), email: uniqueEmail('member') }
  await database.db.insert(user).values({ ...created, name: 'Member' })
  return created
}

async function roleOf(accountId: string): Promise<string | undefined> {
  const [row] = await database.db.select({ role: workspaceMember.role }).from(workspaceMember).where(eq(workspaceMember.userId, accountId))
  return row?.role
}

describe('grantRole, for `make member`', () => {
  it('adds an account through the plugin, logs it, and a repeat changes nothing', async () => {
    const { workspaces, lines } = service()
    const target = await createTestWorkspace(database.db, 'grant')
    const person = await account()

    const added = await workspaces.grantRole({ email: person.email, workspaceSlug: target.slug, role: 'owner', changeRole: false })
    expect(added).toEqual({ kind: 'added', email: person.email, workspace: target.slug, role: 'owner' })
    expect(lines.some((line) => line.includes('workspaces: member added'))).toBe(true)
    expect(await workspaces.listForAccount(person.id)).toEqual([{ ...target, role: 'owner' }])

    const again = await workspaces.grantRole({ email: person.email, workspaceSlug: target.slug, role: 'owner', changeRole: false })
    expect(again.kind).toBe('unchanged')
  })

  it('leaves a different existing role alone without changeRole, and changes it with', async () => {
    const { workspaces } = service()
    const target = await createTestWorkspace(database.db, 'grant-other')
    const owner = await account()
    const person = await account()
    await addMembership(database.db, target.id, owner.id, 'owner')
    await addMembership(database.db, target.id, person.id, 'viewer')

    const left = await workspaces.grantRole({ email: person.email, workspaceSlug: target.slug, role: 'editor', changeRole: false })
    expect(left).toEqual({ kind: 'has_other_role', email: person.email, workspace: target.slug, role: 'viewer' })
    expect(describeGrantRoleOutcome(left, fixtureInstance.settings.seedWorkspaces)).toContain('CHANGE=yes')
    expect(await roleOf(person.id)).toBe('viewer')

    const changed = await workspaces.grantRole({ email: person.email, workspaceSlug: target.slug, role: 'editor', changeRole: true })
    expect(changed).toEqual({ kind: 'changed', email: person.email, workspace: target.slug, from: 'viewer', role: 'editor' })
    expect(await roleOf(person.id)).toBe('editor')
  })

  it('will not demote the last owner, even with changeRole', async () => {
    const { workspaces } = service()
    const target = await createTestWorkspace(database.db, 'grant-last-owner')
    const owner = await account()
    const other = await account()
    await addMembership(database.db, target.id, owner.id, 'owner')
    await addMembership(database.db, target.id, other.id, 'viewer')

    const outcome = await workspaces.grantRole({ email: owner.email, workspaceSlug: target.slug, role: 'viewer', changeRole: true })

    expect(outcome).toEqual({ kind: 'last_owner', email: owner.email, workspace: target.slug })
    expect(await roleOf(owner.id)).toBe('owner')
  })

  it('refuses a first member who is not an owner', async () => {
    const { workspaces } = service()
    const target = await createTestWorkspace(database.db, 'grant-first')
    const person = await account()

    const outcome = await workspaces.grantRole({ email: person.email, workspaceSlug: target.slug, role: 'viewer', changeRole: false })

    expect(outcome).toEqual({ kind: 'last_owner', email: person.email, workspace: target.slug })
    expect(await roleOf(person.id)).toBeUndefined()
  })

  it('treats a membership added at the same moment as unchanged', async () => {
    // A plugin double that reports the race: someone else added the member
    // between grantRole's read and its call.
    const real = createTestAuth(database.db, silentLogger).workspaces
    const racing: WorkspaceChanges = { ...real, addMember: () => Promise.resolve({ kind: 'refused', refusal: 'already_member' }) }
    const { workspaces } = service(racing)
    const target = await createTestWorkspace(database.db, 'grant-race')
    const person = await account()

    const outcome = await workspaces.grantRole({ email: person.email, workspaceSlug: target.slug, role: 'owner', changeRole: false })

    expect(outcome).toEqual({ kind: 'unchanged', email: person.email, workspace: target.slug, role: 'owner' })
  })

  it('refuses an unknown account or workspace', async () => {
    const { workspaces } = service()
    const target = await createTestWorkspace(database.db, 'grant-missing')
    const person = await account()

    expect((await workspaces.grantRole({ email: uniqueEmail('nobody'), workspaceSlug: target.slug, role: 'viewer', changeRole: false })).kind).toBe('no_account')
    expect((await workspaces.grantRole({ email: person.email, workspaceSlug: 'no-such-workspace', role: 'viewer', changeRole: false })).kind).toBe('no_workspace')
  })

  it("names the instance's seeded workspaces when the workspace is unknown", () => {
    const names = new Intl.ListFormat('en-AU', { type: 'conjunction' }).format(fixtureInstance.settings.seedWorkspaces.map((seed) => seed.name))

    expect(describeGrantRoleOutcome({ kind: 'no_workspace', workspace: 'no-such-workspace' }, fixtureInstance.settings.seedWorkspaces)).toBe(
      `No workspace "no-such-workspace". Run \`lumen seed\` to create ${names}.`,
    )
    expect(names).toBe('Head office, North and South')
  })
})
