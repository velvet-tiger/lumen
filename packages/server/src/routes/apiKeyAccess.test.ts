import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { ApiKeyService } from '../services/apiKeys.ts'
import { createTestApp, testApiKeyService, testAuthConfig } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { addMembership, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson } from '../testing/workspaces.ts'

/**
 * Which routes a person's API key reaches (VEL-542, ADR-0015), over HTTP against
 * real Postgres. A key acts for its person in each workspace the person is in.
 * It reaches the record, link, tag and handbook routes, and the type list,
 * owner candidates, contracting entities and rail sections those routes need. Every other route
 * answers a key 401, so the matrix test below walks every route the app
 * registers, not a list written by hand.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

/** The paths a workspace API key reaches. Every other `/v1` path refuses a key. */
const KEY_ROUTE_PREFIXES = [
  '/v1/workspaces/:slug/records',
  '/v1/workspaces/:slug/tags',
  '/v1/workspaces/:slug/handbook',
  '/v1/record-types',
  '/v1/workspaces/:slug/owner-candidates',
  '/v1/sections',
  // Search reaches every workspace the key's person is in, at the key's role (VEL-538).
  '/v1/search',
  // The organisation's contracting entities, which a Vendor or policy Page names (ADR-0025).
  '/v1/contracting-entities',
  // An instance's own routes, the fixture's here (ADR-0033).
  '/v1/ext/bookings/workspaces/:slug',
] as const

/**
 * The paths that take no credential at all, so a key is neither admitted nor
 * refused with 401. Kelpie's signature is the webhook's only credential
 * (ADR-0028); with no registered webhook it answers 404.
 */
const CREDENTIAL_FREE_PATHS: ReadonlyMap<string, number> = new Map([['/v1/kelpie/webhooks/:workspaceId', 404]])

const MODIFYING_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const

function reachesKeys(path: string): boolean {
  return KEY_ROUTE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}:`))
}

/** A path with each parameter filled: the workspace's slug, and a made-up id for the rest. */
function concretePath(path: string, slug: string): string {
  return path.replace(/:(\w+)/gu, (_match, name: string) => (name === 'slug' ? slug : '00000000-0000-4000-8000-000000000000'))
}

function keyService(): ApiKeyService {
  return testApiKeyService(database.db)
}

const workspaceKeysPath = (slug: string) => `/v1/workspaces/${slug}/api-keys`

function bearer(secret: string): Headers {
  return new Headers({ authorization: `Bearer ${secret}`, 'content-type': 'application/json' })
}

function cookieHeaders(person: SignedInPerson): Headers {
  return new Headers({ cookie: person.cookie, origin: testAuthConfig.url, 'content-type': 'application/json' })
}

function pageBody(ownerId: string, title: string) {
  return { type: 'page', title, status: 'published', ownerId, body: `# ${title}`, fields: {}, classification: 'internal' }
}

describe('workspace API keys over HTTP (VEL-542)', () => {
  it('refuses a key on every route outside the record, link, tag and handbook routes, and admits it to those', async () => {
    const app: Hono = createTestApp(database.db, silentLogger)
    const t = await createRecordTeam(database.db, 'keymatrix')
    const created = await keyService().createMine(t.editor, { name: 'Matrix', role: 'editor' })
    if (created.kind === 'refused') {
      throw new Error(`Could not create the matrix key: ${created.refusal}`)
    }

    const routes = app.routes.filter((route) => route.path.startsWith('/v1/') && !route.path.startsWith('/v1/auth'))
    const methods = routes.filter((route) => route.method !== 'ALL')

    expect(methods.length).toBeGreaterThan(0)

    for (const route of methods) {
      const path = concretePath(route.path, t.workspace.slug)
      const body = MODIFYING_METHODS.some((method) => method === route.method) ? JSON.stringify({}) : undefined
      const headers = bearer(created.value.secret)
      const response = body === undefined ? await app.request(path, { method: route.method, headers }) : await app.request(path, { method: route.method, headers, body })

      const credentialFree = CREDENTIAL_FREE_PATHS.get(route.path)

      if (credentialFree !== undefined) {
        expect(response.status, `${route.method} ${route.path}`).toBe(credentialFree)
      } else if (reachesKeys(route.path)) {
        expect(response.status, `${route.method} ${route.path}`).not.toBe(401)
      } else {
        expect(response.status, `${route.method} ${route.path}`).toBe(401)
      }
    }
  })

  it('lets an editor key write a record in its workspace, and a viewer key only read', async () => {
    const app = createTestApp(database.db, silentLogger)
    const t: RecordTeam = await createRecordTeam(database.db, 'keywrite')
    const editorKey = await keyService().createMine(t.editor, { name: 'Editor key', role: 'editor' })
    const viewerKey = await keyService().createMine(t.viewer, { name: 'Viewer key', role: 'viewer' })
    if (editorKey.kind === 'refused' || viewerKey.kind === 'refused') {
      throw new Error('Could not create the test keys')
    }

    const created = await app.request(`/v1/workspaces/${t.workspace.slug}/records`, {
      method: 'POST',
      headers: bearer(editorKey.value.secret),
      body: JSON.stringify(pageBody(t.person.id, 'Written by a key')),
    })
    expect(created.status).toBe(201)
    const recordId = ((await created.json()) as { readonly record: { readonly id: string } }).record.id

    const refusedWrite = await app.request(`/v1/workspaces/${t.workspace.slug}/records`, {
      method: 'POST',
      headers: bearer(viewerKey.value.secret),
      body: JSON.stringify(pageBody(t.person.id, 'Refused for a viewer key')),
    })
    expect(refusedWrite.status).toBe(403)

    const read = await app.request(`/v1/workspaces/${t.workspace.slug}/records/${recordId}`, { headers: bearer(viewerKey.value.secret) })
    expect(read.status).toBe(200)

    const history = await app.request(`/v1/workspaces/${t.workspace.slug}/records/${recordId}/revisions`, { headers: bearer(editorKey.value.secret) })
    const historyText = await history.text()
    expect(history.status).toBe(200)
    expect(historyText).toContain('"kind":"api_key"')
    expect(historyText).toContain(t.editor.actor.account.name)
  })

  it('refuses a key on another workspace, as not_found', async () => {
    const app = createTestApp(database.db, silentLogger)
    const mine = await createRecordTeam(database.db, 'keymine')
    const theirs = await createRecordTeam(database.db, 'keytheirs')
    const key = await keyService().createMine(mine.editor, { name: 'Mine only', role: 'editor' })
    if (key.kind === 'refused') {
      throw new Error('Could not create the key')
    }

    const response = await app.request(`/v1/workspaces/${theirs.workspace.slug}/records`, { headers: bearer(key.value.secret) })

    expect(response.status).toBe(404)
  })

  it('accepts the Bearer scheme name in any letter case, keeping the secret as sent', async () => {
    const app = createTestApp(database.db, silentLogger)
    const t = await createRecordTeam(database.db, 'keycase')
    const key = await keyService().createMine(t.editor, { name: 'Any case', role: 'editor' })
    if (key.kind === 'refused') {
      throw new Error('Could not create the key')
    }
    // Tags, not records: the team's Person is a test type this app's production registry would not read.
    const path = `/v1/workspaces/${t.workspace.slug}/tags`

    for (const scheme of ['bearer', 'BEARER', 'BeArEr']) {
      expect((await app.request(path, { headers: { authorization: `${scheme} ${key.value.secret}` } })).status, scheme).toBe(200)
    }

    expect((await app.request(path, { headers: { authorization: `Bearer ${key.value.secret.toUpperCase()}` } })).status).toBe(401)
  })

  it('refuses a revoked key on its next request', async () => {
    const app = createTestApp(database.db, silentLogger)
    const t = await createRecordTeam(database.db, 'keyrevoked')
    const key = await keyService().createMine(t.editor, { name: 'Soon revoked', role: 'editor' })
    if (key.kind === 'refused') {
      throw new Error('Could not create the key')
    }
    // Tags, not records: the team's Person is a test type this app's production registry would not read.
    const path = `/v1/workspaces/${t.workspace.slug}/tags`

    expect((await app.request(path, { headers: bearer(key.value.secret) })).status).toBe(200)
    await keyService().revokeMine(t.editor, key.value.key.id)

    expect((await app.request(path, { headers: bearer(key.value.secret) })).status).toBe(401)
  })

  it('lets a person make, list and revoke their own key with a session, and lets an owner revoke a member’s key', async () => {
    const app = createTestApp(database.db, silentLogger)
    const t = await createRecordTeam(database.db, 'keyowner')
    const owner = await signInPerson(database.db, app, 'keyowner-owner')
    const editor = await signInPerson(database.db, app, 'keyowner-editor')
    await addMembership(database.db, t.workspace.id, owner.accountId, 'owner')
    await addMembership(database.db, t.workspace.id, editor.accountId, 'editor')

    const created = await app.request('/v1/api-keys', { method: 'POST', headers: cookieHeaders(editor), body: JSON.stringify({ name: 'Deploys', role: 'viewer' }) })
    expect(created.status).toBe(201)
    const body = (await created.json()) as { readonly key: { readonly id: string }; readonly secret: string }
    expect(body.secret).toMatch(/^lum_/u)

    const listed = await app.request('/v1/api-keys', { headers: cookieHeaders(editor) })
    expect(listed.status).toBe(200)
    expect(await listed.text()).not.toContain(body.secret)

    const ownersView = await app.request(workspaceKeysPath(t.workspace.slug), { headers: cookieHeaders(owner) })
    expect(ownersView.status).toBe(200)
    expect(await ownersView.text()).toContain(body.key.id)

    const revokedByOwner = await app.request(`${workspaceKeysPath(t.workspace.slug)}/${body.key.id}/revoke`, { method: 'POST', headers: cookieHeaders(owner) })
    expect(revokedByOwner.status).toBe(200)

    const afterRevoke = await app.request(`/v1/workspaces/${t.workspace.slug}/records`, { headers: bearer(body.secret) })
    expect(afterRevoke.status).toBe(401)
  })

  it('refuses an editor the workspace’s key list, and refuses a key the key routes', async () => {
    const app = createTestApp(database.db, silentLogger)
    const t = await createRecordTeam(database.db, 'keyeditor')
    const editor = await signInPerson(database.db, app, 'keyeditor-editor')
    await addMembership(database.db, t.workspace.id, editor.accountId, 'editor')

    expect((await app.request(workspaceKeysPath(t.workspace.slug), { headers: cookieHeaders(editor) })).status).toBe(403)

    const made = await keyService().createMine(t.editor, { name: 'Refused on the key list', role: 'viewer' })
    if (made.kind === 'refused') {
      throw new Error('Could not make the key')
    }
    expect((await app.request('/v1/api-keys', { headers: bearer(made.value.secret) })).status).toBe(401)
    expect((await app.request(workspaceKeysPath(t.workspace.slug), { headers: bearer(made.value.secret) })).status).toBe(401)
  })

  it('refuses a person key change made from another origin', async () => {
    const app = createTestApp(database.db, silentLogger)
    const t = await createRecordTeam(database.db, 'keyorigin')
    const owner = await signInPerson(database.db, app, 'keyorigin-owner')
    await addMembership(database.db, t.workspace.id, owner.accountId, 'owner')

    const response = await app.request('/v1/api-keys', {
      method: 'POST',
      headers: new Headers({ cookie: owner.cookie, origin: 'https://elsewhere.example', 'content-type': 'application/json' }),
      body: JSON.stringify({ name: 'Forged', role: 'viewer' }),
    })

    expect(response.status).toBe(403)
  })
})
