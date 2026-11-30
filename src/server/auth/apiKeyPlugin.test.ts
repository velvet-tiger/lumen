import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { apiKeyTable } from '../db/schema/index.ts'
import { createApiKeyService } from '../services/apiKeys.ts'
import { createTestApp, createTestAuth, testAuthConfig } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { recordCaller } from '../testing/records.ts'
import { createTestWorkspace, addMembership, signInPerson } from '../testing/workspaces.ts'

/**
 * LIT-36, ADR-0015: the API key plugin as Lumen configures it, against real
 * Postgres. These tests pin what the design rests on: a key's secret is stored
 * hashed, a key verifies to the person it belongs to, a disabled or deleted key
 * is refused on its next check, a key has no request limit, and the plugin's
 * HTTP paths stay closed.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

/** A person with a key, made through the service Lumen uses, and the key's secret. */
async function personWithKey(label: string) {
  const person = await recordCaller(database.db, label)
  const workspace = await createTestWorkspace(database.db, label)
  // A workspace with members must have an owner (migration 0003), so the person is its owner.
  await addMembership(database.db, workspace.id, person.actor.account.id, 'owner')

  const made = await createApiKeyService({ db: database.db, auth: createTestAuth(database.db, silentLogger), now: () => new Date() }).createMine(person, {
    name: 'Plugin check',
    role: 'editor',
  })
  if (made.kind === 'refused') {
    throw new Error(`Could not make the key: ${made.refusal}`)
  }

  return { person, key: made.value.key, secret: made.value.secret }
}

describe('the API key plugin, as Lumen configures it (ADR-0015)', () => {
  it('stores the secret hashed, and a key verifies to the person it belongs to', async () => {
    const { person, key, secret } = await personWithKey('plugin-hash')

    const [row] = await database.db.select().from(apiKeyTable).where(eq(apiKeyTable.id, key.id))
    expect(row?.key).not.toBe(secret)
    expect(row?.accountId).toBe(person.actor.account.id)

    const check = await createTestAuth(database.db, silentLogger).verifyApiKey(secret)
    expect(check).toEqual({ kind: 'valid', keyId: key.id, accountId: person.actor.account.id })
  })

  it('refuses a disabled key on its next check', async () => {
    const { person, key, secret } = await personWithKey('plugin-disabled')
    const service = createApiKeyService({ db: database.db, auth: createTestAuth(database.db, silentLogger), now: () => new Date() })

    await service.revokeMine(person, key.id)

    expect((await createTestAuth(database.db, silentLogger).verifyApiKey(secret)).kind).toBe('refused')
  })

  it('refuses a deleted key on its next check', async () => {
    const { key, secret } = await personWithKey('plugin-deleted')

    await database.db.delete(apiKeyTable).where(eq(apiKeyTable.id, key.id))

    expect((await createTestAuth(database.db, silentLogger).verifyApiKey(secret)).kind).toBe('refused')
  })

  it('records the last request on each check', async () => {
    const { key, secret } = await personWithKey('plugin-last-request')
    const [before] = await database.db.select().from(apiKeyTable).where(eq(apiKeyTable.id, key.id))
    expect(before?.lastRequest).toBeNull()

    await createTestAuth(database.db, silentLogger).verifyApiKey(secret)

    const [after] = await database.db.select().from(apiKeyTable).where(eq(apiKeyTable.id, key.id))
    expect(after?.lastRequest).not.toBeNull()
  })

  it('checks a key on every request with no request limit', async () => {
    const { secret } = await personWithKey('plugin-many')
    const auth = createTestAuth(database.db, silentLogger)

    for (let attempt = 0; attempt < 15; attempt += 1) {
      expect((await auth.verifyApiKey(secret)).kind).toBe('valid')
    }
  })

  it('closes the plugin HTTP paths with 404', async () => {
    const app = createTestApp(database.db, silentLogger)
    const owner = await signInPerson(database.db, app, 'plugin-closed')
    const workspace = await createTestWorkspace(database.db, 'plugin-closed')
    await addMembership(database.db, workspace.id, owner.accountId, 'owner')

    const response = await app.request('/v1/auth/api-key/create', {
      method: 'POST',
      headers: new Headers({ cookie: owner.cookie, origin: testAuthConfig.url, 'content-type': 'application/json' }),
      body: JSON.stringify({ name: 'Forged', userId: owner.accountId }),
    })

    expect(response.status).toBe(404)
  })
})
