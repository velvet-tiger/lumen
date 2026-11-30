import { isAPIError } from 'better-auth/api'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { workspaceApiKey } from '../db/schema/index.ts'
import { createTestApp, testAuthConfig } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { addMembership, createTestWorkspace, signInPerson } from '../testing/workspaces.ts'
import { createBetterAuth } from './createAuth.ts'
import { createInvitationLookup } from './invitations.ts'

/**
 * LIT-36: Better Auth's API key plugin, as Lumen configures it, against real
 * Postgres. These tests pin what the design rests on: a key belongs to one
 * workspace, its secret is stored hashed, only owners manage keys, a key
 * carries its own permissions, and a disabled or deleted key is refused on its
 * next check.
 *
 * The plugin refuses to set a key's permissions on a call that carries request
 * headers ("server-only"). So a key is created by a server call that names the
 * account in `userId` and passes no headers. The plugin still checks that
 * account's role in the workspace. Lumen's service must take that account from
 * the verified session, never from the request body.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

function betterAuth() {
  return createBetterAuth({
    config: testAuthConfig,
    db: database.db,
    logger: silentLogger,
    invitations: createInvitationLookup(database.db),
    now: () => new Date(),
  })
}

type Auth = ReturnType<typeof betterAuth>

/** The error code of a refused call. Resolves 'accepted' when the call succeeds. Unexpected errors fail the test. */
async function refusalOf(call: () => Promise<unknown>): Promise<string> {
  try {
    await call()
    return 'accepted'
  } catch (error: unknown) {
    if (isAPIError(error) && typeof error.body?.code === 'string') {
      return error.body.code
    }

    throw error
  }
}

/** An owner, a viewer and an account outside the workspace, each with a session, in a fresh workspace. */
async function workspaceWithPeople(label: string) {
  const app = createTestApp(database.db, silentLogger)
  const owner = await signInPerson(database.db, app, `${label}-owner`)
  const viewer = await signInPerson(database.db, app, `${label}-viewer`)
  const outsider = await signInPerson(database.db, app, `${label}-outsider`)
  const workspace = await createTestWorkspace(database.db, label)

  await addMembership(database.db, workspace.id, owner.accountId, 'owner')
  await addMembership(database.db, workspace.id, viewer.accountId, 'viewer')

  return {
    app,
    workspace,
    ownerCookie: owner.cookie,
    owner: { accountId: owner.accountId, headers: new Headers({ cookie: owner.cookie }) },
    viewer: { accountId: viewer.accountId, headers: new Headers({ cookie: viewer.cookie }) },
    outsider: { accountId: outsider.accountId, headers: new Headers({ cookie: outsider.cookie }) },
  }
}

/** A key made through the plugin's own create call, as the plugin's contract is tested. Lumen's service creates keys itself (ADR-0014). */
function createKey(auth: Auth, workspaceId: string, accountId: string, permissions: Record<string, string[]> = { record: ['read'] }) {
  return auth.api.createApiKey({ body: { name: 'ci', organizationId: workspaceId, userId: accountId, permissions } })
}

async function rowOf(id: string) {
  const [row] = await database.db.select().from(workspaceApiKey).where(eq(workspaceApiKey.id, id))

  if (row === undefined) {
    throw new Error(`No workspace_api_key row with id ${id}`)
  }

  return row
}

describe('Better Auth API key plugin, as Lumen configures it', () => {
  it('stores the key hashed, and never returns the key after creation', async () => {
    const auth = betterAuth()
    const { workspace, owner } = await workspaceWithPeople('hashed')

    const created = await createKey(auth, workspace.id, owner.accountId)

    const row = await rowOf(created.id)
    expect(created.key).toMatch(/^lum_/)
    expect(row.key).not.toBe(created.key)
    expect(row.workspaceId).toBe(workspace.id)

    const listed = await auth.api.listApiKeys({ query: { organizationId: workspace.id }, headers: owner.headers })
    const serialised = JSON.stringify(listed)
    expect(serialised).not.toContain(created.key)
    expect(serialised).not.toContain(row.key)
  })

  it('verifies a key with the permissions it holds, and reports its workspace', async () => {
    const auth = betterAuth()
    const { workspace, owner } = await workspaceWithPeople('verify')
    const created = await createKey(auth, workspace.id, owner.accountId)

    const result = await auth.api.verifyApiKey({ body: { key: created.key, permissions: { record: ['read'] } } })

    expect(result.valid).toBe(true)
    expect(result.key?.referenceId).toBe(workspace.id)
  })

  it('refuses a key for a permission it does not hold', async () => {
    const auth = betterAuth()
    const { workspace, owner } = await workspaceWithPeople('permission')
    const created = await createKey(auth, workspace.id, owner.accountId)

    const result = await auth.api.verifyApiKey({ body: { key: created.key, permissions: { record: ['write'] } } })

    expect(result.valid).toBe(false)
  })

  it('refuses a disabled key on its next check', async () => {
    const auth = betterAuth()
    const { workspace, owner } = await workspaceWithPeople('disabled')
    const created = await createKey(auth, workspace.id, owner.accountId)

    await auth.api.updateApiKey({ body: { keyId: created.id, enabled: false }, headers: owner.headers })
    const result = await auth.api.verifyApiKey({ body: { key: created.key, permissions: { record: ['read'] } } })

    expect(result.valid).toBe(false)
    expect(result.error?.code).toBe('KEY_DISABLED')
  })

  it('refuses a deleted key on its next check', async () => {
    const auth = betterAuth()
    const { workspace, owner } = await workspaceWithPeople('deleted')
    const created = await createKey(auth, workspace.id, owner.accountId)

    await auth.api.deleteApiKey({ body: { keyId: created.id }, headers: owner.headers })
    const result = await auth.api.verifyApiKey({ body: { key: created.key, permissions: { record: ['read'] } } })

    expect(result.valid).toBe(false)
  })

  it('refuses a viewer, who holds no API key permission, from creating a key', async () => {
    const auth = betterAuth()
    const { workspace, viewer } = await workspaceWithPeople('viewer')

    const refusal = await refusalOf(() => createKey(auth, workspace.id, viewer.accountId))

    expect(refusal).toBe('INSUFFICIENT_API_KEY_PERMISSIONS')
  })

  it('refuses an account outside the workspace', async () => {
    const auth = betterAuth()
    const { workspace, outsider } = await workspaceWithPeople('outsider')

    const refusal = await refusalOf(() => createKey(auth, workspace.id, outsider.accountId))

    expect(refusal).toBe('USER_NOT_MEMBER_OF_ORGANIZATION')
  })

  it('records the last request on each check', async () => {
    const auth = betterAuth()
    const { workspace, owner } = await workspaceWithPeople('last-used')
    const created = await createKey(auth, workspace.id, owner.accountId)
    expect((await rowOf(created.id)).lastRequest).toBeNull()

    await auth.api.verifyApiKey({ body: { key: created.key, permissions: { record: ['read'] } } })

    expect((await rowOf(created.id)).lastRequest).not.toBeNull()
  })

  it('closes the plugin HTTP paths with 404', async () => {
    const { app, workspace, ownerCookie } = await workspaceWithPeople('closed')
    const headers = new Headers({ cookie: ownerCookie, origin: testAuthConfig.url, 'content-type': 'application/json' })

    const response = await app.request('/v1/auth/api-key/create', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'ci', organizationId: workspace.id }),
    })

    expect(response.status).toBe(404)
  })
})
