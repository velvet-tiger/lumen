import { randomUUID } from 'node:crypto'

import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { auditEntriesAbout } from '../testing/audit.ts'
import { createTestApp, testApiKeyService } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, recordCaller } from '../testing/records.ts'
import { as, signInPerson } from '../testing/workspaces.ts'
import { createContractingEntityService } from './contractingEntities.ts'
import type { ContractingEntityService } from './contractingEntities.ts'
import type { PlatformAdminCaller } from './platformAdmin.ts'

/**
 * The contracting entity list (VEL-601, ADR-0025), against real Postgres.
 * The database is shared, so each test uses keys and names of its own and
 * looks only at its own entries.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function service(): ContractingEntityService {
  return createContractingEntityService({ db: database.db, logger: silentLogger, now: () => new Date() })
}

/** A key no other test uses. */
function freshKey(label: string): string {
  return `${label}_${randomUUID().replaceAll('-', '')}`
}

async function adminCaller(label: string): Promise<PlatformAdminCaller> {
  const caller = await recordCaller(database.db, label)
  await grantPlatformAdmin(database.db, caller.actor.account.id)

  return { account: caller.actor.account, surface: 'ui' }
}

async function plainCaller(label: string): Promise<PlatformAdminCaller> {
  const caller = await recordCaller(database.db, label)

  return { account: caller.actor.account, surface: 'ui' }
}

describe('the contracting entity service', () => {
  it('lets a platform admin create, rename, archive and restore an entry, each with one audit entry naming the key', async () => {
    const admin = await adminCaller('ce-admin')
    const key = freshKey('north')
    const created = okValue(await service().create(admin, { key, name: `North ${key}` }))

    expect(created).toMatchObject({ key, name: `North ${key}`, archived: false })

    const renamed = okValue(await service().rename(admin, created.id, `North Pty ${key}`))
    expect(renamed).toMatchObject({ key, name: `North Pty ${key}` })
    // The same name again changes nothing and records nothing.
    okValue(await service().rename(admin, created.id, `North Pty ${key}`))

    expect(okValue(await service().archive(admin, created.id)).archived).toBe(true)
    expect(await service().archive(admin, created.id)).toEqual({ kind: 'refused', refusal: 'contracting_entity_already_archived' })
    expect(okValue(await service().restore(admin, created.id)).archived).toBe(false)
    expect(await service().restore(admin, created.id)).toEqual({ kind: 'refused', refusal: 'contracting_entity_not_archived' })

    const entries = await auditEntriesAbout(database.db, created.id)
    expect(entries.map((entry) => entry.action).sort()).toEqual([
      'contracting_entity.archived',
      'contracting_entity.created',
      'contracting_entity.renamed',
      'contracting_entity.restored',
    ])
    expect(entries.every((entry) => entry.workspaceId === null && JSON.stringify(entry.details) === JSON.stringify({ key }))).toBe(true)
    expect(entries.every((entry) => entry.actorAccountId === admin.account.id && entry.surface === 'ui')).toBe(true)
  })

  it('lists current entries by name, and archived ones only when asked, for any caller', async () => {
    const admin = await adminCaller('ce-list')
    const reader = await recordCaller(database.db, 'ce-reader')
    const current = okValue(await service().create(admin, { key: freshKey('cur'), name: `Current ${randomUUID()}` }))
    const archived = okValue(await service().create(admin, { key: freshKey('old'), name: `Old ${randomUUID()}` }))
    okValue(await service().archive(admin, archived.id))

    const currentOnly = okValue(await service().list(reader, {})).map((entry) => entry.id)
    const everything = okValue(await service().list(reader, { includeArchived: true })).map((entry) => entry.id)

    expect(currentOnly).toContain(current.id)
    expect(currentOnly).not.toContain(archived.id)
    expect(everything).toEqual(expect.arrayContaining([current.id, archived.id]))
  })

  it('refuses anyone but a platform admin with not_found, before looking at the input, and writes nothing', async () => {
    const admin = await adminCaller('ce-owner')
    const other = await plainCaller('ce-other')
    const entry = okValue(await service().create(admin, { key: freshKey('mine'), name: `Mine ${randomUUID()}` }))
    const key = freshKey('nope')

    expect(await service().create(other, { key, name: 'Not allowed' })).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(await service().create(other, { key: 'Bad Key', name: '' })).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(await service().rename(other, entry.id, 'Taken over')).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(await service().archive(other, entry.id)).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(await service().restore(other, entry.id)).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(okValue(await service().list(await recordCaller(database.db, 'ce-other-reader'), { includeArchived: true })).some((listed) => listed.key === key)).toBe(false)
    expect((await auditEntriesAbout(database.db, entry.id)).map((audit) => audit.action)).toEqual(['contracting_entity.created'])
  })

  it('refuses a bad key or name, a key or name in use, and an unknown id', async () => {
    const admin = await adminCaller('ce-rules')
    const key = freshKey('taken')
    const name = `Taken ${randomUUID()}`
    const entry = okValue(await service().create(admin, { key, name }))
    okValue(await service().archive(admin, entry.id))

    expect(await service().create(admin, { key: 'Has Spaces', name: 'Fine' })).toEqual({ kind: 'refused', refusal: 'invalid_contracting_entity_key' })
    expect(await service().create(admin, { key: 'double__underscore', name: 'Fine' })).toEqual({ kind: 'refused', refusal: 'invalid_contracting_entity_key' })
    expect(await service().create(admin, { key: 'x'.repeat(101), name: 'Fine' })).toEqual({ kind: 'refused', refusal: 'invalid_contracting_entity_key' })
    expect(await service().create(admin, { key: freshKey('ok'), name: '   ' })).toEqual({ kind: 'refused', refusal: 'invalid_contracting_entity_name' })
    // An archived entry still holds its key and its name.
    expect(await service().create(admin, { key, name: `Other ${randomUUID()}` })).toEqual({ kind: 'refused', refusal: 'contracting_entity_key_taken' })
    expect(await service().create(admin, { key: freshKey('dup'), name: name.toUpperCase() })).toEqual({ kind: 'refused', refusal: 'contracting_entity_name_taken' })

    const second = okValue(await service().create(admin, { key: freshKey('second'), name: `Second ${randomUUID()}` }))
    expect(await service().rename(admin, second.id, name)).toEqual({ kind: 'refused', refusal: 'contracting_entity_name_taken' })
    expect(await service().rename(admin, randomUUID(), 'Nobody')).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(await service().archive(admin, 'not-a-uuid')).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(await service().restore(admin, randomUUID())).toEqual({ kind: 'refused', refusal: 'not_found' })
  })
})

describe('the contracting entity routes', () => {
  async function routeWorld(label: string): Promise<{ readonly app: Hono; readonly admin: Awaited<ReturnType<typeof signInPerson>>; readonly other: Awaited<ReturnType<typeof signInPerson>> }> {
    const app = createTestApp(database.db, silentLogger)
    const admin = await signInPerson(database.db, app, `${label}-admin`)
    const other = await signInPerson(database.db, app, `${label}-other`)
    await grantPlatformAdmin(database.db, admin.accountId)

    return { app, admin, other }
  }

  it('lets a platform admin change the list under /v1/admin, and anyone signed in read it', async () => {
    const { app, admin, other } = await routeWorld('ce-routes')
    const key = freshKey('route')

    const created = await app.request('/v1/admin/contracting-entities', as(admin, { method: 'POST', body: { key, name: `Route ${key}` } }))
    expect(created.status).toBe(201)
    const { contractingEntity } = (await created.json()) as { contractingEntity: { id: string; key: string; archived: boolean } }
    expect(contractingEntity).toMatchObject({ key, archived: false })

    const path = `/v1/admin/contracting-entities/${contractingEntity.id}`
    expect((await app.request(path, as(admin, { method: 'PATCH', body: { name: `Renamed ${key}` } }))).status).toBe(200)
    expect((await app.request(`${path}/archive`, as(admin, { method: 'POST' }))).status).toBe(200)
    expect((await app.request(`${path}/archive`, as(admin, { method: 'POST' }))).status).toBe(409)

    const current = (await (await app.request('/v1/contracting-entities', as(other))).json()) as { contractingEntities: { key: string }[] }
    const all = (await (await app.request('/v1/contracting-entities?includeArchived=true', as(other))).json()) as { contractingEntities: { key: string; name: string }[] }
    expect(current.contractingEntities.map((entry) => entry.key)).not.toContain(key)
    expect(all.contractingEntities.find((entry) => entry.key === key)?.name).toBe(`Renamed ${key}`)

    expect((await app.request(`${path}/restore`, as(admin, { method: 'POST' }))).status).toBe(200)
    expect((await app.request('/v1/contracting-entities?includeArchived=yes', as(other))).status).toBe(400)
    expect((await app.request('/v1/contracting-entities?other=1', as(other))).status).toBe(400)
  })

  it('answers 404 to anyone else on the admin routes, and 401 to nobody signed in', async () => {
    const { app, admin, other } = await routeWorld('ce-hidden')
    const created = await app.request('/v1/admin/contracting-entities', as(admin, { method: 'POST', body: { key: freshKey('hid'), name: `Hidden ${randomUUID()}` } }))
    const { contractingEntity } = (await created.json()) as { contractingEntity: { id: string } }
    const path = `/v1/admin/contracting-entities/${contractingEntity.id}`

    expect((await app.request('/v1/admin/contracting-entities', as(other, { method: 'POST', body: { key: freshKey('no'), name: 'No' } }))).status).toBe(404)
    expect((await app.request(path, as(other, { method: 'PATCH', body: { name: 'No' } }))).status).toBe(404)
    expect((await app.request(`${path}/archive`, as(other, { method: 'POST' }))).status).toBe(404)
    expect((await app.request('/v1/contracting-entities')).status).toBe(401)
    // A body with anything else in it is refused.
    expect((await app.request(path, as(admin, { method: 'PATCH', body: { name: 'Fine', key: 'changed' } }))).status).toBe(400)
    // An oversized key or name is refused at the route, before the service reads it.
    expect((await app.request('/v1/admin/contracting-entities', as(admin, { method: 'POST', body: { key: 'k'.repeat(101), name: 'Long' } }))).status).toBe(400)
    expect((await app.request(path, as(admin, { method: 'PATCH', body: { name: 'n'.repeat(101) } }))).status).toBe(400)
  })

  it('lets an API key read the list, and never change it', async () => {
    const app = createTestApp(database.db, silentLogger)
    const team = await createRecordTeam(database.db, 'ce-key')
    const made = await testApiKeyService(database.db).createMine(team.editor, { name: 'List key', role: 'editor' })

    if (made.kind === 'refused') {
      throw new Error(`Could not create the key: ${made.refusal}`)
    }

    const headers = { authorization: `Bearer ${made.value.secret}`, 'content-type': 'application/json' }
    expect((await app.request('/v1/contracting-entities', { headers })).status).toBe(200)
    expect((await app.request('/v1/admin/contracting-entities', { method: 'POST', headers, body: JSON.stringify({ key: freshKey('k'), name: 'K' }) })).status).toBe(401)
  })
})
