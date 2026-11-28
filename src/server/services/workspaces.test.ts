import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { user } from '../db/schema/index.ts'
import { createTestAuth, testAuthConfig, uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordingLogger } from '../testing/logger.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'
import { createWorkspaceService, describeGrantRoleOutcome } from './workspaces.ts'

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

function service() {
  const { logger, lines } = createRecordingLogger()
  const auth = createTestAuth(database.db, logger)
  const workspaces = createWorkspaceService({
    db: database.db,
    changes: auth.workspaces,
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

describe('grantRole, for `make member`', () => {
  it('adds an account through the plugin, logs it, and a repeat changes nothing', async () => {
    const { workspaces, lines } = service()
    const target = await createTestWorkspace(database.db, 'grant')
    const person = await account()

    const added = await workspaces.grantRole({ email: person.email, workspaceSlug: target.slug, role: 'owner' })
    expect(added).toEqual({ kind: 'added', email: person.email, workspace: target.slug, role: 'owner' })
    expect(lines.some((line) => line.includes('workspaces: member added'))).toBe(true)
    expect(await workspaces.listForAccount(person.id)).toEqual([target])

    const again = await workspaces.grantRole({ email: person.email, workspaceSlug: target.slug, role: 'owner' })
    expect(again.kind).toBe('unchanged')
  })

  it('leaves a different existing role alone and says so', async () => {
    const { workspaces } = service()
    const target = await createTestWorkspace(database.db, 'grant-other')
    const person = await account()
    await addMembership(database.db, target.id, person.id, 'viewer')

    const outcome = await workspaces.grantRole({ email: person.email, workspaceSlug: target.slug, role: 'owner' })

    expect(outcome).toEqual({ kind: 'has_other_role', email: person.email, workspace: target.slug, role: 'viewer' })
    expect(describeGrantRoleOutcome(outcome)).toContain('already viewer')
  })

  it('refuses an unknown account or workspace', async () => {
    const { workspaces } = service()
    const target = await createTestWorkspace(database.db, 'grant-missing')
    const person = await account()

    expect((await workspaces.grantRole({ email: uniqueEmail('nobody'), workspaceSlug: target.slug, role: 'viewer' })).kind).toBe('no_account')
    expect((await workspaces.grantRole({ email: person.email, workspaceSlug: 'no-such-workspace', role: 'viewer' })).kind).toBe('no_workspace')
  })
})
