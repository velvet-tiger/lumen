import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import type { Caller } from '../actor.ts'
import { workspaceMember } from '../db/schema/index.ts'
import { createApiKeyService } from '../services/apiKeys.ts'
import type { ApiKeyService } from '../services/apiKeys.ts'
import { createTestApp, createTestAuth, testAuthConfig } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordingLogger, silentLogger } from '../testing/logger.ts'
import { recordCaller } from '../testing/records.ts'
import type { AccountRecordCaller } from '../testing/records.ts'
import { addMembership, createTestWorkspace, signInPerson } from '../testing/workspaces.ts'
import type { TestWorkspace } from '../testing/workspaces.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { MCP_PATH, mcpRoutes } from './mcpRoutes.ts'
import { defineMcpTool } from './mcpServer.ts'

/**
 * The MCP endpoint over HTTP against real Postgres (LIT-37, ADR-0016): the
 * Origin check, the bearer challenge, the methods it refuses, and a whole
 * exchange from `initialize` to a `workspaces_list` call.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

function keyService(): ApiKeyService {
  return createApiKeyService({ db: database.db, auth: createTestAuth(database.db, silentLogger), now: () => new Date() })
}

/** The headers a Streamable HTTP client sends, plus any `extra`. */
function mcpHeaders(extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  return { accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...extra }
}

let nextId = 1

function rpcBody(method: string, params: Readonly<Record<string, unknown>> = {}): string {
  return JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params })
}

const INITIALIZE_PARAMS = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'lumen-test', version: '0.0.0' } }

function post(app: Hono, headers: Readonly<Record<string, string>>, body: string = rpcBody('initialize', INITIALIZE_PARAMS)): Promise<Response> {
  return Promise.resolve(app.request(MCP_PATH, { method: 'POST', headers, body }))
}

function bearer(secret: string): Record<string, string> {
  return mcpHeaders({ authorization: `Bearer ${secret}` })
}

const rpcResultSchema = z.object({ jsonrpc: z.literal('2.0'), result: z.record(z.string(), z.unknown()) })

async function rpcResult(response: Response): Promise<Record<string, unknown>> {
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('application/json')

  return rpcResultSchema.parse(await response.json()).result
}

const workspacesResultSchema = z.object({
  structuredContent: z.object({
    workspaces: z.array(z.object({ id: z.string(), slug: z.string(), name: z.string(), role: z.enum(['owner', 'editor', 'viewer']) })),
  }),
  content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
})

async function listWorkspaces(app: Hono, secret: string) {
  const result = await rpcResult(await post(app, bearer(secret), rpcBody('tools/call', { name: 'workspaces_list', arguments: {} })))

  return workspacesResultSchema.parse(result)
}

/** A new workspace with an owner of its own, since the database requires one before any other member. */
async function ownedWorkspace(label: string): Promise<TestWorkspace> {
  const created = await createTestWorkspace(database.db, label)
  const owner = await recordCaller(database.db, `${label}-owner`)
  await addMembership(database.db, created.id, owner.actor.account.id, 'owner')

  return created
}

/** A person with a role in each of two new workspaces, and a key of `keyRole`. */
async function personInTwoWorkspaces(label: string, roles: readonly [WorkspaceRole, WorkspaceRole], keyRole: 'editor' | 'viewer') {
  const person: AccountRecordCaller = await recordCaller(database.db, label)
  const first: TestWorkspace = await ownedWorkspace(`${label}-a`)
  const second: TestWorkspace = await ownedWorkspace(`${label}-b`)
  await addMembership(database.db, first.id, person.actor.account.id, roles[0])
  await addMembership(database.db, second.id, person.actor.account.id, roles[1])
  const created = await keyService().createMine(person, { name: `${label} key`, role: keyRole })

  if (created.kind === 'refused') {
    throw new Error(`Could not create the key: ${created.refusal}`)
  }

  return { person, first, second, key: created.value.key, secret: created.value.secret }
}

describe('the MCP endpoint refuses what it should (LIT-37)', () => {
  it('answers 401 with a bare Bearer challenge when no credential is sent', async () => {
    const response = await post(createTestApp(database.db, silentLogger), mcpHeaders())

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe('Bearer realm="lumen"')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ error: 'unauthenticated' })
  })

  it('answers 401 with error="invalid_token" for a malformed header, an unknown key and a revoked key', async () => {
    const app = createTestApp(database.db, silentLogger)
    const { person, key, secret } = await personInTwoWorkspaces('mcprefused', ['editor', 'viewer'], 'viewer')
    await keyService().revokeMine(person, key.id)

    const headers = [
      mcpHeaders({ authorization: 'Bearer' }),
      mcpHeaders({ authorization: 'Basic dXNlcjpwYXNz' }),
      bearer('lum_not-a-real-key'),
      bearer(secret),
    ]

    for (const header of headers) {
      const response = await post(app, header)

      expect(response.status, header.authorization).toBe(401)
      expect(response.headers.get('www-authenticate'), header.authorization).toBe('Bearer realm="lumen", error="invalid_token"')
      expect(await response.json()).toEqual({ error: 'unauthenticated' })
    }
  })

  it('refuses a session cookie alone', async () => {
    const app = createTestApp(database.db, silentLogger)
    const person = await signInPerson(database.db, app, 'mcpcookie')

    const response = await post(app, mcpHeaders({ cookie: person.cookie, origin: testAuthConfig.url }))

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe('Bearer realm="lumen"')
  })

  it('refuses a foreign Origin with 403, and allows its own origin or none', async () => {
    const app = createTestApp(database.db, silentLogger)
    const { secret } = await personInTwoWorkspaces('mcporigin', ['editor', 'editor'], 'editor')

    const foreign = await post(app, { ...bearer(secret), origin: 'https://evil.example' })
    expect(foreign.status).toBe(403)
    expect(await foreign.json()).toEqual({ error: 'forbidden_origin' })

    // Checked before the credential, so a page cannot probe keys from a browser.
    expect((await post(app, mcpHeaders({ origin: 'https://evil.example' }))).status).toBe(403)

    expect((await post(app, { ...bearer(secret), origin: testAuthConfig.url })).status).toBe(200)
    expect((await post(app, bearer(secret))).status).toBe(200)
  })

  it('answers GET and DELETE with 405 and Allow: POST', async () => {
    const app = createTestApp(database.db, silentLogger)

    for (const method of ['GET', 'DELETE']) {
      const response = await app.request(MCP_PATH, { method, headers: mcpHeaders() })

      expect(response.status, method).toBe(405)
      expect(response.headers.get('allow'), method).toBe('POST')
    }
  })
})

describe('a whole MCP exchange with an API key (LIT-37)', () => {
  it('initialises, lists workspaces_list, and lists both workspaces at the key’s role', async () => {
    const recording = createRecordingLogger()
    const app = createTestApp(database.db, recording.logger)
    const viewer = await personInTwoWorkspaces('mcpflow', ['owner', 'editor'], 'viewer')

    const initialised = await rpcResult(await post(app, bearer(viewer.secret)))
    expect(initialised).toMatchObject({ serverInfo: { name: 'lumen' }, capabilities: { tools: {} } })

    const notified = await post(app, bearer(viewer.secret), JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))
    expect(notified.status).toBe(202)

    const tools = z
      .object({ tools: z.array(z.object({ name: z.string(), inputSchema: z.unknown(), outputSchema: z.unknown() })) })
      .parse(await rpcResult(await post(app, bearer(viewer.secret), rpcBody('tools/list'))))
    expect(tools.tools.map((tool) => tool.name)).toContain('workspaces_list')

    const listed = await listWorkspaces(app, viewer.secret)
    const byId = new Map(listed.structuredContent.workspaces.map((entry) => [entry.id, entry]))
    expect(byId.get(viewer.first.id)).toEqual({ id: viewer.first.id, slug: viewer.first.slug, name: viewer.first.name, role: 'viewer' })
    expect(byId.get(viewer.second.id)?.role).toBe('viewer')
    expect(listed.structuredContent.workspaces).toHaveLength(2)
    expect(JSON.parse(listed.content[0]?.text ?? '')).toEqual(listed.structuredContent)

    // One line per call, with ids only: no email address, no arguments.
    const callLines = recording.lines.filter((line) => line.includes('"mcp tool call"'))
    expect(callLines).toHaveLength(1)
    expect(callLines[0]).toContain(viewer.key.id)
    expect(callLines[0]).toContain('"outcome":"ok"')
    expect(callLines[0]).not.toContain(viewer.person.actor.account.email)
  })

  it('caps an editor key at editor where its person is owner', async () => {
    const app = createTestApp(database.db, silentLogger)
    const editor = await personInTwoWorkspaces('mcpcap', ['owner', 'viewer'], 'editor')

    const roles = new Map((await listWorkspaces(app, editor.secret)).structuredContent.workspaces.map((entry) => [entry.id, entry.role]))

    expect(roles.get(editor.first.id)).toBe('editor')
    expect(roles.get(editor.second.id)).toBe('viewer')
  })

  it('stops listing a workspace on the next request once the person is removed from it', async () => {
    const app = createTestApp(database.db, silentLogger)
    const team = await personInTwoWorkspaces('mcpremoved', ['editor', 'editor'], 'editor')
    expect((await listWorkspaces(app, team.secret)).structuredContent.workspaces).toHaveLength(2)

    await database.db
      .delete(workspaceMember)
      .where(and(eq(workspaceMember.workspaceId, team.second.id), eq(workspaceMember.userId, team.person.actor.account.id)))

    const after = (await listWorkspaces(app, team.secret)).structuredContent.workspaces
    expect(after.map((entry) => entry.id)).toEqual([team.first.id])
  })
})

describe('the caller MCP tools receive (LIT-37)', () => {
  it('is the key’s actor on the mcp surface', async () => {
    const { key, secret, person } = await personInTwoWorkspaces('mcpcaller', ['editor', 'editor'], 'editor')
    const seen: Caller[] = []
    const probe = defineMcpTool({
      name: 'probe',
      title: 'Probe',
      description: 'Records its caller.',
      inputShape: {},
      outputShape: {},
      readOnly: true,
      run: ({ caller }) => {
        seen.push(caller)
        return Promise.resolve({ kind: 'ok', value: {} })
      },
    })
    const app = new Hono()
    app.route('/', mcpRoutes({ logger: silentLogger, apiKeys: keyService(), tools: [probe], publicOrigin: testAuthConfig.url }))

    await rpcResult(await post(app, bearer(secret), rpcBody('tools/call', { name: 'probe', arguments: {} })))

    expect(seen).toEqual([{ surface: 'mcp', actor: { kind: 'api_key', key: { keyId: key.id, accountId: person.actor.account.id, role: 'editor' } } }])
  })

  it('answers a tool that throws with internal_error, never the raw message', async () => {
    const { secret } = await personInTwoWorkspaces('mcpthrows', ['editor', 'editor'], 'editor')
    const recording = createRecordingLogger()
    const failing = defineMcpTool({
      name: 'failing',
      title: 'Failing',
      description: 'Always throws.',
      inputShape: {},
      outputShape: {},
      readOnly: true,
      run: () => Promise.reject(new Error('query failed with parameter s3cret-value')),
    })
    const app = new Hono()
    app.route('/', mcpRoutes({ logger: recording.logger, apiKeys: keyService(), tools: [failing], publicOrigin: testAuthConfig.url }))

    const result = await rpcResult(await post(app, bearer(secret), rpcBody('tools/call', { name: 'failing', arguments: {} })))

    expect(result).toEqual({ content: [{ type: 'text', text: 'internal_error' }], isError: true })
    expect(recording.lines.some((line) => line.includes('"outcome":"error"'))).toBe(true)
  })
})
