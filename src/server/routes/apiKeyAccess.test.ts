import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createApiKeyService } from '../services/apiKeys.ts'
import type { ApiKeyService } from '../services/apiKeys.ts'
import { createTestAuth, createTestApp, testAuthConfig } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { addMembership, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson } from '../testing/workspaces.ts'

/**
 * Which routes a workspace API key reaches (LIT-36, ADR-0014), over HTTP against
 * real Postgres. A key reaches the record, link, tag and handbook routes of its
 * own workspace, and the type list and owner candidates those routes need.
 * Every other route answers a key 401, so the matrix test below walks every
 * route the app registers, not a list written by hand.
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
  '/v1/owner-candidates',
  '/v1/link-targets',
] as const

const MODIFYING_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const

function reachesKeys(path: string): boolean {
  return KEY_ROUTE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}:`))
}

/** A path with each parameter filled: the workspace's slug, and a made-up id for the rest. */
function concretePath(path: string, slug: string): string {
  return path.replace(/:(\w+)/gu, (_match, name: string) => (name === 'slug' ? slug : '00000000-0000-4000-8000-000000000000'))
}

function keyService(): ApiKeyService {
  return createApiKeyService({ db: database.db, auth: createTestAuth(database.db, silentLogger), now: () => new Date() })
}

function bearer(secret: string): Headers {
  return new Headers({ authorization: `Bearer ${secret}`, 'content-type': 'application/json' })
}

function cookieHeaders(person: SignedInPerson): Headers {
  return new Headers({ cookie: person.cookie, origin: testAuthConfig.url, 'content-type': 'application/json' })
}

function pageBody(ownerId: string, title: string) {
  return { type: 'page', title, status: 'published', ownerId, body: `# ${title}`, fields: {}, classification: 'internal' }
}

describe('workspace API keys over HTTP (LIT-36)', () => {
  it('refuses a key on every route outside the record, link, tag and handbook routes, and admits it to those', async () => {
    const app: Hono = createTestApp(database.db, silentLogger)
    const t = await createRecordTeam(database.db, 'keymatrix')
    const created = await keyService().create(t.owner, t.workspace.slug, { name: 'Matrix', role: 'editor' })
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

      if (reachesKeys(route.path)) {
        expect(response.status, `${route.method} ${route.path}`).not.toBe(401)
      } else {
        expect(response.status, `${route.method} ${route.path}`).toBe(401)
      }
    }
  })

  it('lets an editor key write a record in its workspace, and a viewer key only read', async () => {
    const app = createTestApp(database.db, silentLogger)
    const t: RecordTeam = await createRecordTeam(database.db, 'keywrite')
    const editorKey = await keyService().create(t.owner, t.workspace.slug, { name: 'Editor key', role: 'editor' })
    const viewerKey = await keyService().create(t.owner, t.workspace.slug, { name: 'Viewer key', role: 'viewer' })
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
    expect(historyText).toContain('Editor key')
  })

  it('refuses a key on another workspace, as not_found', async () => {
    const app = createTestApp(database.db, silentLogger)
    const mine = await createRecordTeam(database.db, 'keymine')
    const theirs = await createRecordTeam(database.db, 'keytheirs')
    const key = await keyService().create(mine.owner, mine.workspace.slug, { name: 'Mine only', role: 'editor' })
    if (key.kind === 'refused') {
      throw new Error('Could not create the key')
    }

    const response = await app.request(`/v1/workspaces/${theirs.workspace.slug}/records`, { headers: bearer(key.value.secret) })

    expect(response.status).toBe(404)
  })

  it('refuses a revoked key on its next request', async () => {
    const app = createTestApp(database.db, silentLogger)
    const t = await createRecordTeam(database.db, 'keyrevoked')
    const key = await keyService().create(t.owner, t.workspace.slug, { name: 'Soon revoked', role: 'editor' })
    if (key.kind === 'refused') {
      throw new Error('Could not create the key')
    }
    const path = `/v1/workspaces/${t.workspace.slug}/records`

    expect((await app.request(path, { headers: bearer(key.value.secret) })).status).toBe(200)
    await keyService().revoke(t.owner, t.workspace.slug, key.value.key.id)

    expect((await app.request(path, { headers: bearer(key.value.secret) })).status).toBe(401)
  })

  it('lets an owner create, list and revoke keys with a session, and refuses an editor', async () => {
    const app = createTestApp(database.db, silentLogger)
    const t = await createRecordTeam(database.db, 'keyowner')
    const owner = await signInPerson(database.db, app, 'keyowner-owner')
    const editor = await signInPerson(database.db, app, 'keyowner-editor')
    await addMembership(database.db, t.workspace.id, owner.accountId, 'owner')
    await addMembership(database.db, t.workspace.id, editor.accountId, 'editor')
    const path = `/v1/workspaces/${t.workspace.slug}/api-keys`

    const refusedForEditor = await app.request(path, { method: 'POST', headers: cookieHeaders(editor), body: JSON.stringify({ name: 'No', role: 'viewer' }) })
    expect(refusedForEditor.status).toBe(403)

    const created = await app.request(path, { method: 'POST', headers: cookieHeaders(owner), body: JSON.stringify({ name: 'Deploys', role: 'viewer' }) })
    expect(created.status).toBe(201)
    const body = (await created.json()) as { readonly key: { readonly id: string }; readonly secret: string }
    expect(body.secret).toMatch(/^lum_/u)

    const listed = await app.request(path, { headers: cookieHeaders(owner) })
    expect(await listed.text()).not.toContain(body.secret)

    const revoked = await app.request(`${path}/${body.key.id}/revoke`, { method: 'POST', headers: cookieHeaders(owner) })
    expect(revoked.status).toBe(200)

    const afterRevoke = await app.request(`/v1/workspaces/${t.workspace.slug}/records`, { headers: bearer(body.secret) })
    expect(afterRevoke.status).toBe(401)
  })

  it('refuses an owner key change made from another origin', async () => {
    const app = createTestApp(database.db, silentLogger)
    const t = await createRecordTeam(database.db, 'keyorigin')
    const owner = await signInPerson(database.db, app, 'keyorigin-owner')
    await addMembership(database.db, t.workspace.id, owner.accountId, 'owner')

    const response = await app.request(`/v1/workspaces/${t.workspace.slug}/api-keys`, {
      method: 'POST',
      headers: new Headers({ cookie: owner.cookie, origin: 'https://elsewhere.example', 'content-type': 'application/json' }),
      body: JSON.stringify({ name: 'Forged', role: 'viewer' }),
    })

    expect(response.status).toBe(403)
  })
})
