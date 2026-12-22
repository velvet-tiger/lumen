import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { checkServerInstance } from '../instance/serverInstance.ts'
import type { ServerInstance } from '../instance/serverInstance.ts'
import { createKelpieClient } from '../kelpie/kelpieClient.ts'
import type { KelpieClient } from '../kelpie/kelpieClient.ts'
import { LUMEN_GUIDE_URI } from '../mcp/lumenGuideText.ts'
import { MCP_PATH } from '../mcp/mcpRoutes.ts'
import { createTestApp, uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { EXTENSION_PROVENANCE, keyOf } from '../testing/extensions.ts'
import { deskMethods, EXAMPLE_DESK_DECLARATION } from '../testing/fixtureInstance/exampleDesk.ts'
import { fixtureInstance, fixtureInstanceWithoutKelpie, fixtureInstanceWithoutProviders } from '../testing/fixtureInstance/instance.ts'
import { fakeKelpie } from '../testing/kelpie.ts'
import { silentLogger } from '../testing/logger.ts'
import { mcpBearer } from '../testing/oauth.ts'
import { createRecordTeam } from '../testing/records.ts'
import { addMembership, as, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson, TestWorkspace } from '../testing/workspaces.ts'
import { defineExternalRefProvider } from './instanceProvider.ts'

/**
 * An instance's own external reference providers, and an instance without
 * Kelpie, through the real app, `/mcp` and Postgres (VEL-763).
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const COMPANY = 'com_01J8ZQ3R9V6X'
const DESK_REFS = fixtureInstanceWithoutKelpie.recordTypes.find((type) => type.name === 'system')?.externalRefs ?? []

/** An instance with both systems, whose System points at each. The other instances are what it may become. */
const instanceWithBoth: ServerInstance = {
  ...fixtureInstance,
  recordTypes: fixtureInstance.recordTypes.map((type) =>
    type.name === 'system' ? { ...type, externalRefs: [{ provider: 'kelpie', objectType: 'company', label: 'Kelpie company' }, ...DESK_REFS] } : type,
  ),
}

function appOf(instance: ServerInstance, kelpieClient?: KelpieClient): Hono {
  return createTestApp(
    database.db,
    silentLogger,
    undefined,
    checkServerInstance(instance).recordTypes,
    undefined,
    undefined,
    undefined,
    kelpieClient,
    undefined,
    undefined,
    undefined,
    instance.externalRefProviders ?? [],
  )
}

const recordSchema = z.object({ record: z.object({ id: z.string(), revision: z.number() }) })
const refSchema = z.object({ id: z.string(), provider: z.string(), displayName: z.string() }).loose()
const addedSchema = z.object({ ref: refSchema, revision: z.number() }).loose()

interface World {
  readonly owner: SignedInPerson
  readonly workspace: TestWorkspace
  readonly systemId: string
  readonly secret: string
  readonly recordPath: string
  readonly refsPath: string
}

/** A workspace with an owner who is signed in, a Person, and a System owned by that Person. */
async function worldIn(app: Hono, label: string): Promise<World> {
  const owner = await signInPerson(database.db, app, label)
  const { workspace, person } = await createRecordTeam(database.db, label)
  await addMembership(database.db, workspace.id, owner.accountId, 'owner')
  const created = await app.request(
    `/v1/workspaces/${workspace.slug}/records`,
    as(owner, { method: 'POST', body: { type: 'system', title: 'Print server', status: 'live', ownerId: person.id, body: '', classification: 'internal', fields: {} } }),
  )
  const text = await created.text()
  expect(created.status, text).toBe(201)
  const { id } = recordSchema.parse(JSON.parse(text)).record
  const recordPath = `/v1/workspaces/${workspace.slug}/records/${id}`

  return { owner, workspace, systemId: id, secret: (await keyOf(database.db, owner)).secret, recordPath, refsPath: `${recordPath}/external-refs` }
}

async function addRef(app: Hono, w: World, revision: number, body: Readonly<Record<string, unknown>>): Promise<Response> {
  return app.request(w.refsPath, as(w.owner, { method: 'POST', body, headers: { 'if-match': `"${revision}"` } }))
}

async function rpc(app: Hono, secret: string, method: string, params: Readonly<Record<string, unknown>> = {}): Promise<string> {
  const response = await app.request(MCP_PATH, { method: 'POST', headers: mcpBearer(secret), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  expect(response.status).toBe(200)

  return response.text()
}

const tool = (app: Hono, secret: string, name: string, args: Readonly<Record<string, unknown>>) => rpc(app, secret, 'tools/call', { name, arguments: args })

it('a test app refuses a provider the real server would refuse', () => {
  const broken = defineExternalRefProvider({ declaration: EXAMPLE_DESK_DECLARATION, create: () => { throw new Error('no desk') } })

  expect(() => appOf({ ...fixtureInstance, externalRefProviders: [broken] })).toThrow('The external reference providers are invalid: provider "example_desk": create failed: Error: no desk')
})

describe('a provider of the instance’s own', () => {
  it('is searched, added, listed, refreshed, read for contacts and removed over REST', async () => {
    const app = appOf(fixtureInstanceWithoutKelpie)
    const w = await worldIn(app, 'own-provider-rest')

    const search = await app.request(`${w.refsPath}/search?provider=example_desk&objectType=ticket&q=printer`, as(w.owner))
    expect(await search.json()).toMatchObject({ items: [{ externalId: 'T-1', displayName: 'Printer offline' }, { externalId: 'T-2' }], createUrl: 'https://desk.example.com/new' })

    const ticket = addedSchema.parse(await (await addRef(app, w, 1, { provider: 'example_desk', objectType: 'ticket', address: 'https://desk.example.com/T-1' })).json())
    const queue = addedSchema.parse(await (await addRef(app, w, 2, { provider: 'example_desk', objectType: 'queue', address: 'Q-1' })).json())
    expect(ticket.ref).toMatchObject({ provider: 'example_desk', displayName: 'Printer offline', status: 'Open', providerDisplayName: 'Example Desk' })

    expect(await (await app.request(w.refsPath, as(w.owner))).json()).toMatchObject({ refs: [{ id: ticket.ref.id }, { id: queue.ref.id }] })
    expect((await app.request(`${w.refsPath}/${ticket.ref.id}/refresh`, as(w.owner, { method: 'POST' }))).status).toBe(200)
    expect(await (await app.request(`${w.refsPath}/${queue.ref.id}/contacts`, as(w.owner))).json()).toMatchObject({ contacts: [{ name: 'Dana Desk' }] })
    expect((await app.request(`${w.refsPath}/${ticket.ref.id}`, as(w.owner, { method: 'DELETE', headers: { 'if-match': '"3"' } }))).status).toBe(200)
  })

  it('is added and read over MCP', async () => {
    const app = appOf(fixtureInstanceWithoutKelpie)
    const w = await worldIn(app, 'own-provider-mcp')
    const added = await tool(app, w.secret, 'external_ref_add', {
      workspace_id: w.workspace.id, record_id: w.systemId, provider: 'example_desk', object_type: 'ticket', address: 'T-1', expected_revision: 1, ...EXTENSION_PROVENANCE,
    })

    expect(added).toContain('Printer offline')
    expect(await tool(app, w.secret, 'record_get', { workspace_id: w.workspace.id, record_id: w.systemId })).toContain('Printer offline')
  })

  it('that fails answers 424 with core’s message, and never fails the record page', async () => {
    const down = () => Promise.reject(new Error('socket closed'))
    const broken = defineExternalRefProvider({ declaration: EXAMPLE_DESK_DECLARATION, create: () => ({ ...deskMethods, fetch: down, search: down, contacts: down }) })
    const good = appOf(fixtureInstanceWithoutKelpie)
    const app = appOf({ ...fixtureInstanceWithoutKelpie, externalRefProviders: [broken] })
    const w = await worldIn(good, 'own-provider-down')
    const { ref } = addedSchema.parse(await (await addRef(good, w, 1, { provider: 'example_desk', objectType: 'queue', address: 'Q-1' })).json())

    const failures = [
      await addRef(app, w, 2, { provider: 'example_desk', objectType: 'ticket', address: 'T-1' }),
      await app.request(`${w.refsPath}/search?provider=example_desk&objectType=ticket&q=printer`, as(w.owner)),
      await app.request(`${w.refsPath}/${ref.id}/refresh`, as(w.owner, { method: 'POST' })),
      await app.request(`${w.refsPath}/${ref.id}/contacts`, as(w.owner)),
    ]

    for (const failure of failures) {
      expect(failure.status).toBe(424)
      expect(await failure.text()).toContain('Lumen could not read from Example Desk.')
    }

    expect((await app.request(w.recordPath, as(w.owner))).status).toBe(200)
    expect(await (await app.request(w.refsPath, as(w.owner))).text()).toContain('Printers')
  })
})

describe('an instance without Kelpie', () => {
  it('answers every Kelpie path as it answers a path that never existed', async () => {
    const app = appOf(fixtureInstanceWithoutKelpie)
    const w = await worldIn(app, 'kelpie-off-routes')
    const at = `/v1/workspaces/${w.workspace.slug}`
    const paths = [
      ['GET', `${at}/kelpie`, `${at}/nothing`],
      ['PUT', `${at}/kelpie`, `${at}/nothing`],
      ['DELETE', `${at}/kelpie`, `${at}/nothing`],
      ['POST', `${at}/kelpie/test`, `${at}/nothing/test`],
      ['GET', `${at}/kelpie/member-matches`, `${at}/nothing/member-matches`],
      ['POST', `/v1/kelpie/webhooks/${w.workspace.id}`, `/v1/nothing/webhooks/${w.workspace.id}`],
    ] as const

    for (const [method, path, unknown] of paths) {
      const init = as(w.owner, { method, ...(method === 'GET' ? {} : { body: {} }) })
      const [answered, expected] = [await app.request(path, init), await app.request(unknown, init)]

      expect(answered.status, path).toBe(404)
      expect(await answered.text()).toBe(await expected.text())
    }

    // Not one route is left, and with Kelpie on there are some, so the list above is not misspelt.
    const kelpiePaths = (built: Hono) => built.routes.map((route) => route.path).filter((path) => path.includes('kelpie'))
    expect(kelpiePaths(app)).toEqual([])
    expect(new Set(kelpiePaths(appOf(fixtureInstance)))).toEqual(
      new Set(['/v1/kelpie/webhooks/:workspaceId', ...['', '/test', '/member-matches'].map((path) => `/v1/workspaces/:slug/kelpie${path}`)]),
    )
  })

  it('has no Kelpie block on a Person’s page, and tells the web which providers it has', async () => {
    const [on, off, none] = [appOf(fixtureInstance), appOf(fixtureInstanceWithoutKelpie), appOf(fixtureInstanceWithoutProviders)]
    const w = await worldIn(off, 'kelpie-off-person')
    const made = await off.request(
      `/v1/workspaces/${w.workspace.slug}/records`,
      as(w.owner, { method: 'POST', body: { type: 'person', title: 'Robin Reader', status: 'active', body: '', classification: 'personal_information', fields: { email: uniqueEmail('robin') } } }),
    )
    const { record } = recordSchema.parse(await made.json())
    const page = async (app: Hono) => {
      const response = await app.request(`/v1/people/${record.id}`, as(w.owner))
      expect(response.status).toBe(200)

      return z.record(z.string(), z.unknown()).parse(await response.json())
    }
    const providers = async (app: Hono) => z.object({ externalRefProviders: z.array(z.string()) }).parse(await (await app.request('/v1/sections', as(w.owner))).json()).externalRefProviders

    expect(Object.keys(await page(on))).toContain('kelpie')
    expect(Object.keys(await page(off))).not.toContain('kelpie')
    expect(await providers(on)).toEqual(['kelpie', 'example_desk'])
    expect(await providers(off)).toEqual(['example_desk'])
    expect(await providers(none)).toEqual([])
  })

  it.each([
    ['its own provider', fixtureInstanceWithoutKelpie, true],
    ['no provider', fixtureInstanceWithoutProviders, false],
  ])('and with %s names no Kelpie to an agent', async (_case, instance, hasDesk) => {
    const app = appOf(instance)
    const w = await worldIn(app, 'kelpie-off-words')
    const said = [await rpc(app, w.secret, 'tools/list'), await rpc(app, w.secret, 'resources/list'), await rpc(app, w.secret, 'resources/read', { uri: LUMEN_GUIDE_URI }), await tool(app, w.secret, 'lumen_guide', {})]

    for (const text of said) {
      expect(text).not.toMatch(/kelpie/iu)
    }

    expect(said[0]).toContain('external_ref_remove')
    expect(said[0]?.includes('Example Desk')).toBe(hasDesk)
    expect(said[2]?.includes('example_desk')).toBe(hasDesk)
  })
})

describe('references left by a provider the instance no longer lists', () => {
  /** A System that points at a Kelpie company and a desk ticket, made while both were on. */
  async function leftBehind(label: string) {
    const client = createKelpieClient({ fetch: fakeKelpie({ records: { [`companies/${COMPANY}`]: { id: COMPANY, name: 'Acme Hosting', summary: 'Hosts us' } } }).fetch, timeoutMs: 1_000 })
    const both = appOf(instanceWithBoth, client)
    const w = await worldIn(both, label)
    const connected = await both.request(`/v1/workspaces/${w.workspace.slug}/kelpie`, as(w.owner, { method: 'PUT', body: { baseUrl: 'https://au.kelpiecrm.com', apiKey: 'kp_live_left_behind_key_1' } }))
    expect(connected.status).toBe(200)
    const company = addedSchema.parse(await (await addRef(both, w, 1, { provider: 'kelpie', objectType: 'company', address: COMPANY })).json())
    const ticket = addedSchema.parse(await (await addRef(both, w, 2, { provider: 'example_desk', objectType: 'ticket', address: 'T-1' })).json())

    return { w, company: company.ref, ticket: ticket.ref }
  }

  it.each([
    ['Kelpie is off', 'left-kelpie', fixtureInstanceWithoutKelpie, 'kelpie'],
    ['its own provider is gone', 'left-own', { ...fixtureInstance, recordTypes: instanceWithBoth.recordTypes.map((type) => (type.name === 'system' ? { ...type, externalRefs: [{ provider: 'kelpie', objectType: 'company', label: 'Kelpie company' }] } : type)), externalRefProviders: fixtureInstance.externalRefProviders?.slice(0, 1) }, 'example_desk'],
    ['both are gone', 'left-both', fixtureInstanceWithoutProviders, 'kelpie'],
  ] as const)('still show, break nothing, and can only be removed when %s', async (_case, label, instance, dropped) => {
    const { w, company, ticket } = await leftBehind(label)
    const app = appOf(instance)
    const ref = dropped === 'kelpie' ? company : ticket
    const text = async (path: string) => {
      const response = await app.request(path, as(w.owner))
      const body = await response.text()
      expect(response.status, `${path}: ${body}`).toBe(200)

      return body
    }

    // Every read that shows references, or the record that holds them.
    for (const path of [w.recordPath, w.refsPath]) {
      const body = await text(path)
      expect(body).toContain('Acme Hosting')
      expect(body).toContain('Printer offline')
    }
    const rows = await text(`/v1/workspaces/${w.workspace.slug}/records?type=system`)
    expect(rows).toContain('Acme Hosting')
    expect(rows).toContain('Printer offline')
    expect(await text(`${w.recordPath}/revisions`)).toContain('"revision":3')
    expect(await text(`${w.recordPath}/revisions/3`)).toContain(ref.provider)
    const got = await tool(app, w.secret, 'record_get', { workspace_id: w.workspace.id, record_id: w.systemId })
    expect(got).toContain('Acme Hosting')
    expect(got).not.toContain('"isError":true')
    expect(await tool(app, w.secret, 'record_history', { workspace_id: w.workspace.id, record_id: w.systemId })).not.toContain('"isError":true')

    // It cannot be asked again, added again or searched.
    expect(await (await app.request(`${w.refsPath}/${ref.id}/refresh`, as(w.owner, { method: 'POST' }))).json()).toMatchObject({ error: 'object_type_not_allowed' })
    expect(await (await app.request(`${w.refsPath}/${ref.id}/contacts`, as(w.owner))).json()).toMatchObject({ error: 'contacts_not_supported' })
    const again = await addRef(app, w, 3, { provider: dropped, objectType: dropped === 'kelpie' ? 'company' : 'ticket', address: 'T-2' })
    expect(await again.json()).toMatchObject({ error: 'object_type_not_allowed' })
    const search = await app.request(`${w.refsPath}/search?provider=${dropped}&objectType=${dropped === 'kelpie' ? 'company' : 'ticket'}&q=printer`, as(w.owner))
    expect(await search.json()).toMatchObject({ error: 'object_type_not_allowed' })

    // The record still changes, reverts and gives the reference up.
    const edited = await app.request(w.recordPath, as(w.owner, { method: 'PATCH', body: { title: 'Print server two' }, headers: { 'if-match': '"3"' } }))
    expect(edited.status, await edited.text()).toBe(200)
    const reverted = await app.request(`${w.recordPath}/revert`, as(w.owner, { method: 'POST', body: { toRevision: 1 }, headers: { 'if-match': '"4"' } }))
    expect(reverted.status, await reverted.text()).toBe(200)
    expect(await text(w.refsPath)).toContain(ref.displayName)
    const removed = await app.request(`${w.refsPath}/${ref.id}`, as(w.owner, { method: 'DELETE', headers: { 'if-match': '"5"' } }))
    expect(removed.status, await removed.text()).toBe(200)
    expect(await text(w.refsPath)).not.toContain(ref.displayName)

    // The other one goes over MCP.
    const other = ref === company ? ticket : company
    const gone = await tool(app, w.secret, 'external_ref_remove', { workspace_id: w.workspace.id, record_id: w.systemId, ref_id: other.id, expected_revision: 6, ...EXTENSION_PROVENANCE })
    expect(gone).not.toContain('"isError":true')
    expect(await (await app.request(w.refsPath, as(w.owner))).json()).toMatchObject({ refs: [] })
  })

  it('do not stop the seed', async () => {
    const { w } = await leftBehind('left-seed')
    const program = `const { runLumenCommand } = await import(${JSON.stringify(new URL('../index.ts', import.meta.url).href)});
      const { fixtureInstanceWithoutProviders: instance } = await import(${JSON.stringify(new URL('../testing/fixtureInstance/instance.ts', import.meta.url).href)});
      await runLumenCommand({ instance, argv: ['seed'] })`

    // Rejects when the command exits with anything but 0.
    await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', program], { env: { DATABASE_URL: database.url, LOG_LEVEL: 'error' } })
    expect((await appOf(fixtureInstanceWithoutProviders).request(w.recordPath, as(w.owner))).status).toBe(200)
  })

  it('leave Kelpie’s audit entries readable', async () => {
    const { w } = await leftBehind('left-audit')
    const response = await appOf(fixtureInstanceWithoutKelpie).request(`/v1/audit?workspace=${w.workspace.slug}`, as(w.owner))
    const body = await response.text()

    expect(response.status, body).toBe(200)
    expect(body).toContain('kelpie_connection.')
    expect(body).toContain('external_ref.added')
  })
})
