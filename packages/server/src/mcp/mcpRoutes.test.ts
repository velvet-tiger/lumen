import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import type { Caller } from '../actor.ts'
import { reinstateAccess, revokeAccess } from '../auth/revocation.ts'
import { auditEntry, workspaceMember } from '../db/schema/index.ts'
import type { Logger } from '../logger.ts'
import type { WorkspaceView } from '../services/workspaces.ts'
import { createWorkspaceService } from '../services/workspaces.ts'
import { createTestApp, createTestAuth, FROM_COMMAND_LINE, testApiKeyService, testAuthConfig, testOAuthConnectionService, noAttachments, noContractingEntities, noCoverage, noRateLimits, noSearch } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { testExternalRefService } from '../testing/kelpie.ts'
import { createRecordingLogger, silentLogger } from '../testing/logger.ts'
import { recordCaller, testLinkService, testRecordService } from '../testing/records.ts'
import type { AccountRecordCaller } from '../testing/records.ts'
import { addMembership, createTestWorkspace, signInPerson } from '../testing/workspaces.ts'
import type { TestWorkspace } from '../testing/workspaces.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { lumenGuide } from './lumenGuideText.ts'
import { MCP_PATH, MCP_REQUEST_MAX_BYTES, MCP_REQUEST_TIMEOUT_MS, mcpRoutes } from './mcpRoutes.ts'
import { defineMcpTool } from './mcpServer.ts'
import type { McpTool } from './mcpServer.ts'
import { shippedMcpTools } from './tools/shippedTools.ts'
import { UNKNOWN_WORKSPACE_MESSAGE } from './workspaceArgument.ts'

/**
 * The MCP endpoint over HTTP against real Postgres (VEL-543, ADR-0016): the
 * Origin check, the bearer challenge, the methods and bodies it refuses, the
 * log line for each tool call, workspace-scoped tools, and a whole exchange
 * from `initialize` to a `workspaces_list` call.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

/** The headers a Streamable HTTP client sends, plus any `extra`. */
function mcpHeaders(extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  return { accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...extra }
}

let nextId = 1

function rpcBody(method: string, params: Readonly<Record<string, unknown>> = {}): string {
  return JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params })
}

function toolCallBody(name: string, args: Readonly<Record<string, unknown>> = {}): string {
  return rpcBody('tools/call', { name, arguments: args })
}

const INITIALIZE_PARAMS = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'lumen-test', version: '0.0.0' } }

function post(app: Hono, headers: Readonly<Record<string, string>>, body: string = rpcBody('initialize', INITIALIZE_PARAMS)): Promise<Response> {
  return Promise.resolve(app.request(MCP_PATH, { method: 'POST', headers, body }))
}

function bearer(secret: string, extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  return mcpHeaders({ authorization: `Bearer ${secret}`, ...extra })
}

const rpcResultSchema = z.object({ jsonrpc: z.literal('2.0'), result: z.record(z.string(), z.unknown()) })
const toolErrorSchema = z.object({ content: z.array(z.object({ type: z.literal('text'), text: z.string() })), isError: z.literal(true) })

async function rpcResult(response: Response): Promise<Record<string, unknown>> {
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('application/json')

  return rpcResultSchema.parse(await response.json()).result
}

/** A tool's answer: compact JSON in one text block, and nothing else (decision 83). */
const textResultSchema = z.object({ content: z.tuple([z.object({ type: z.literal('text'), text: z.string() })]) }).strict()

/** The JSON a successful tool call answered with. */
function toolJson(result: Record<string, unknown>): unknown {
  return JSON.parse(textResultSchema.parse(result).content[0].text)
}

const workspacesAnswerSchema = z.object({
  workspaces: z.array(z.object({ id: z.string(), slug: z.string(), name: z.string(), role: z.enum(['owner', 'editor', 'viewer']) })),
})

async function listWorkspaces(app: Hono, secret: string) {
  return workspacesAnswerSchema.parse(toolJson(await rpcResult(await post(app, bearer(secret), toolCallBody('workspaces_list')))))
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
  const created = await testApiKeyService(database.db).createMine(person, { name: `${label} key`, role: keyRole })

  if (created.kind === 'refused') {
    throw new Error(`Could not create the key: ${created.refusal}`)
  }

  return { person, first, second, key: created.value.key, secret: created.value.secret }
}

/** `/mcp` alone, with `tools`, so a test can register tools that never ship. */
function mcpOnlyApp(tools: readonly McpTool[], logger: Logger = silentLogger, requestTimeoutMs: number = MCP_REQUEST_TIMEOUT_MS): Hono {
  const workspaces = createWorkspaceService({
    db: database.db,
    changes: createTestAuth(database.db, silentLogger).workspaces,
    logger: silentLogger,
    allowedDomains: testAuthConfig.allowedDomains,
    now: () => new Date(),
  })
  const app = new Hono()
  app.route('/', mcpRoutes({ logger, apiKeys: testApiKeyService(database.db), oauthConnections: testOAuthConnectionService(database.db), workspaces, tools, guide: lumenGuide([]), publicOrigin: testAuthConfig.url, requestTimeoutMs, rateLimits: noRateLimits }))

  return app
}

/** The challenges with the protected resource metadata and scopes (VEL-550, ADR-0019). */
const BARE_CHALLENGE = 'Bearer realm="lumen", resource_metadata="http://localhost/.well-known/oauth-protected-resource/mcp", scope="lumen:read lumen:write offline_access"'
const INVALID_TOKEN_CHALLENGE = 'Bearer realm="lumen", error="invalid_token", resource_metadata="http://localhost/.well-known/oauth-protected-resource/mcp", scope="lumen:read lumen:write offline_access"'

function toolCallLines(lines: readonly string[]): readonly Record<string, unknown>[] {
  return lines.filter((line) => line.includes('"mcp tool call"')).map((line) => z.record(z.string(), z.unknown()).parse(JSON.parse(line)))
}

describe('the MCP endpoint refuses what it should (VEL-543)', () => {
  it('answers 401 with a Bearer challenge naming the resource metadata when no credential is sent', async () => {
    const response = await post(createTestApp(database.db, silentLogger), mcpHeaders())

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe(BARE_CHALLENGE)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ error: 'unauthenticated' })
  })

  it('answers 401 with error="invalid_token" for a malformed header, an unknown key and a revoked key', async () => {
    const app = createTestApp(database.db, silentLogger)
    const { person, key, secret } = await personInTwoWorkspaces('mcprefused', ['editor', 'viewer'], 'viewer')
    await testApiKeyService(database.db).revokeMine(person, key.id)

    const headers = [
      mcpHeaders({ authorization: 'Bearer' }),
      mcpHeaders({ authorization: 'Basic dXNlcjpwYXNz' }),
      bearer('lum_not-a-real-key'),
      bearer(secret),
    ]

    for (const header of headers) {
      const response = await post(app, header)

      expect(response.status, header.authorization).toBe(401)
      expect(response.headers.get('www-authenticate'), header.authorization).toBe(INVALID_TOKEN_CHALLENGE)
      expect(await response.json()).toEqual({ error: 'unauthenticated' })
    }
  })

  it('accepts the scheme name in any letter case', async () => {
    const app = createTestApp(database.db, silentLogger)
    const { secret } = await personInTwoWorkspaces('mcpcase', ['editor', 'editor'], 'editor')

    expect((await post(app, mcpHeaders({ authorization: `bearer ${secret}` }))).status).toBe(200)
    expect((await post(app, mcpHeaders({ authorization: `BEARER ${secret}` }))).status).toBe(200)
  })

  it('refuses a session cookie alone', async () => {
    const app = createTestApp(database.db, silentLogger)
    const person = await signInPerson(database.db, app, 'mcpcookie')

    const response = await post(app, mcpHeaders({ cookie: person.cookie, origin: testAuthConfig.url }))

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe(BARE_CHALLENGE)
  })

  it('refuses a foreign Origin with 403, and allows its own origin or none', async () => {
    const app = createTestApp(database.db, silentLogger)
    const { secret } = await personInTwoWorkspaces('mcporigin', ['editor', 'editor'], 'editor')

    const foreign = await post(app, bearer(secret, { origin: 'https://evil.example' }))
    expect(foreign.status).toBe(403)
    expect(await foreign.json()).toEqual({ error: 'forbidden_origin' })

    // Checked before the credential, so a page cannot probe keys from a browser.
    expect((await post(app, mcpHeaders({ origin: 'https://evil.example' }))).status).toBe(403)

    expect((await post(app, bearer(secret, { origin: testAuthConfig.url }))).status).toBe(200)
    expect((await post(app, bearer(secret))).status).toBe(200)
  })

  it('answers GET and DELETE with 405 and Allow: POST, and never lets an answer be cached', async () => {
    const app = createTestApp(database.db, silentLogger)

    for (const method of ['GET', 'DELETE']) {
      const response = await app.request(MCP_PATH, { method, headers: mcpHeaders() })

      expect(response.status, method).toBe(405)
      expect(response.headers.get('allow'), method).toBe('POST')
      expect(response.headers.get('cache-control'), method).toBe('no-store')
    }

    const { secret } = await personInTwoWorkspaces('mcpnostore', ['editor', 'editor'], 'editor')
    const answered = await post(app, bearer(secret))
    expect(answered.status).toBe(200)
    expect(answered.headers.get('cache-control')).toBe('no-store')
  })

  it('refuses a body over the limit with 413', async () => {
    const app = createTestApp(database.db, silentLogger)
    const { secret } = await personInTwoWorkspaces('mcplarge', ['editor', 'editor'], 'editor')

    const response = await post(app, bearer(secret), 'x'.repeat(MCP_REQUEST_MAX_BYTES + 1))

    expect(response.status).toBe(413)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('answers a body that is not JSON with a JSON-RPC parse error', async () => {
    const app = createTestApp(database.db, silentLogger)
    const { secret } = await personInTwoWorkspaces('mcpparse', ['editor', 'editor'], 'editor')

    const response = await post(app, bearer(secret), '{not json')

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
  })

  it('refuses a JSON-RPC batch, including a call sent with its own cancellation', async () => {
    const app = createTestApp(database.db, silentLogger)
    const { secret } = await personInTwoWorkspaces('mcpbatch', ['editor', 'editor'], 'editor')
    const batch = JSON.stringify([
      { jsonrpc: '2.0', id: 41, method: 'tools/call', params: { name: 'workspaces_list', arguments: {} } },
      { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 41 } },
    ])

    const response = await post(app, bearer(secret), batch)

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Batches are not supported' } })
  })
})

describe('API keys of a person who lost access (VEL-543 review, ADR-0015)', () => {
  it('refuses a revoked person’s key on /v1 and /mcp, and accepts it again once reinstated', async () => {
    const app = createTestApp(database.db, silentLogger)
    const team = await personInTwoWorkspaces('mcprevoked', ['editor', 'editor'], 'editor')
    const recordsPath = `/v1/workspaces/${team.first.slug}/records`
    const email = team.person.actor.account.email

    expect((await app.request(recordsPath, { headers: bearer(team.secret) })).status).toBe(200)

    await revokeAccess(database.db, { allowedDomains: testAuthConfig.allowedDomains, email, now: new Date(), ...FROM_COMMAND_LINE })

    expect((await app.request(recordsPath, { headers: bearer(team.secret) })).status).toBe(401)
    const refused = await post(app, bearer(team.secret))
    expect(refused.status).toBe(401)
    expect(refused.headers.get('www-authenticate')).toBe(INVALID_TOKEN_CHALLENGE)

    await reinstateAccess(database.db, { email, ...FROM_COMMAND_LINE })

    expect((await app.request(recordsPath, { headers: bearer(team.secret) })).status).toBe(200)
    expect((await post(app, bearer(team.secret))).status).toBe(200)
  })

  it('refuses a key whose person’s domain is no longer allowed, on /v1 and /mcp', async () => {
    const team = await personInTwoWorkspaces('mcpdomain', ['editor', 'editor'], 'editor')
    const app = createTestApp(database.db, silentLogger, { ...testAuthConfig, allowedDomains: ['other.example'] })

    expect((await app.request(`/v1/workspaces/${team.first.slug}/records`, { headers: bearer(team.secret) })).status).toBe(401)
    expect((await post(app, bearer(team.secret))).status).toBe(401)
  })

  it('records a key’s first use over MCP on the mcp surface', async () => {
    const app = createTestApp(database.db, silentLogger)
    const team = await personInTwoWorkspaces('mcpfirstuse', ['editor', 'editor'], 'editor')

    await post(app, bearer(team.secret))

    const entries = await database.db
      .select({ surface: auditEntry.surface })
      .from(auditEntry)
      .where(and(eq(auditEntry.action, 'api_key.first_used'), eq(auditEntry.targetId, team.key.id)))
    expect(entries).toEqual([{ surface: 'mcp' }])
  })
})

describe('a whole MCP exchange with an API key (VEL-543)', () => {
  it('initialises, lists workspaces_list, and lists both workspaces at the key’s role', async () => {
    const recording = createRecordingLogger()
    const app = createTestApp(database.db, recording.logger)
    const viewer = await personInTwoWorkspaces('mcpflow', ['owner', 'editor'], 'viewer')

    const initialised = await rpcResult(await post(app, bearer(viewer.secret)))
    expect(initialised).toMatchObject({ serverInfo: { name: 'lumen' }, capabilities: { tools: { listChanged: false } } })

    const notified = await post(app, bearer(viewer.secret), JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))
    expect(notified.status).toBe(202)

    // Requests after initialisation carry the negotiated version.
    const followUp = bearer(viewer.secret, { 'mcp-protocol-version': '2025-06-18' })
    const tools = z
      .object({ tools: z.array(z.object({ name: z.string(), inputSchema: z.unknown(), outputSchema: z.unknown().optional() })) })
      .parse(await rpcResult(await post(app, followUp, rpcBody('tools/list'))))
    expect(tools.tools.map((tool) => tool.name)).toContain('workspaces_list')
    // Text answers only, so no tool advertises an output schema (decision 83).
    expect(tools.tools.map((tool) => tool.outputSchema)).toEqual(tools.tools.map(() => undefined))

    const listed = workspacesAnswerSchema.parse(toolJson(await rpcResult(await post(app, followUp, toolCallBody('workspaces_list')))))
    const byId = new Map(listed.workspaces.map((entry) => [entry.id, entry]))
    expect(byId.get(viewer.first.id)).toEqual({ id: viewer.first.id, slug: viewer.first.slug, name: viewer.first.name, role: 'viewer' })
    expect(byId.get(viewer.second.id)?.role).toBe('viewer')
    expect(listed.workspaces).toHaveLength(2)

    // One line per call, with ids only: no email address, no arguments.
    const lines = toolCallLines(recording.lines)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ tool: 'workspaces_list', key_id: viewer.key.id, account_id: viewer.person.actor.account.id, outcome: 'ok' })
    expect(JSON.stringify(lines)).not.toContain(viewer.person.actor.account.email)
  })

  it('caps an editor key at editor where its person is owner', async () => {
    const app = createTestApp(database.db, silentLogger)
    const editor = await personInTwoWorkspaces('mcpcap', ['owner', 'viewer'], 'editor')

    const roles = new Map((await listWorkspaces(app, editor.secret)).workspaces.map((entry) => [entry.id, entry.role]))

    expect(roles.get(editor.first.id)).toBe('editor')
    expect(roles.get(editor.second.id)).toBe('viewer')
  })

  it('stops listing a workspace on the next request once the person is removed from it', async () => {
    const app = createTestApp(database.db, silentLogger)
    const team = await personInTwoWorkspaces('mcpremoved', ['editor', 'editor'], 'editor')
    expect((await listWorkspaces(app, team.secret)).workspaces).toHaveLength(2)

    await database.db
      .delete(workspaceMember)
      .where(and(eq(workspaceMember.workspaceId, team.second.id), eq(workspaceMember.userId, team.person.actor.account.id)))

    const after = (await listWorkspaces(app, team.secret)).workspaces
    expect(after.map((entry) => entry.id)).toEqual([team.first.id])
  })
})

/** A test-only global tool: does what `behaviour` says, and records each caller. */
function globalProbe(name: string, behaviour: 'ok' | 'refused' | 'throws' | 'slow', seen: Caller[] = []): McpTool {
  return defineMcpTool({
    name,
    scope: 'global',
    title: name,
    description: 'A tool for tests.',
    inputShape: {},
    readOnly: true,
    run: async ({ caller }) => {
      seen.push(caller)

      switch (behaviour) {
        case 'ok':
          return { kind: 'ok', value: {} }
        case 'refused':
          return { kind: 'refused', message: 'Refused for a test.' }
        case 'throws':
          throw new Error('query failed with parameter s3cret-value')
        case 'slow':
          await new Promise((resolve) => setTimeout(resolve, 1_000))
          return { kind: 'ok', value: {} }
      }
    },
  })
}

describe('the tool runner (VEL-543)', () => {
  it('gives tools the key’s actor on the mcp surface', async () => {
    const { key, secret, person } = await personInTwoWorkspaces('mcpcaller', ['editor', 'editor'], 'editor')
    const seen: Caller[] = []
    const app = mcpOnlyApp([globalProbe('probe', 'ok', seen)])

    await rpcResult(await post(app, bearer(secret), toolCallBody('probe')))

    expect(seen).toEqual([{ surface: 'mcp', actor: { kind: 'api_key', key: { keyId: key.id, accountId: person.actor.account.id, role: 'editor' } } }])
  })

  it('writes exactly one log line for every tools/call, whatever its outcome', async () => {
    const { secret } = await personInTwoWorkspaces('mcplines', ['editor', 'editor'], 'editor')
    const cases = [
      { body: toolCallBody('probe_ok'), outcome: 'ok', tool: 'probe_ok' },
      { body: toolCallBody('probe_refused'), outcome: 'refused', tool: 'probe_refused' },
      { body: toolCallBody('probe_throws'), outcome: 'error', tool: 'probe_throws' },
      { body: toolCallBody('probe_ok', { surprise: 1 }), outcome: 'invalid_arguments', tool: 'probe_ok' },
      { body: toolCallBody('no_such_tool'), outcome: 'unknown_tool', tool: 'no_such_tool' },
      { body: toolCallBody('x'.repeat(500)), outcome: 'unknown_tool', tool: 'x'.repeat(100) },
    ] as const

    for (const testCase of cases) {
      const recording = createRecordingLogger()
      const app = mcpOnlyApp([globalProbe('probe_ok', 'ok'), globalProbe('probe_refused', 'refused'), globalProbe('probe_throws', 'throws')], recording.logger)

      await post(app, bearer(secret), testCase.body)

      const lines = toolCallLines(recording.lines)
      expect(lines, testCase.outcome).toHaveLength(1)
      expect(lines[0], testCase.outcome).toMatchObject({ tool: testCase.tool, outcome: testCase.outcome, workspace_id: null })
    }
  })

  it('answers a refused outcome as a tool error with its message', async () => {
    const { secret } = await personInTwoWorkspaces('mcprefusedtool', ['editor', 'editor'], 'editor')
    const app = mcpOnlyApp([globalProbe('probe_refused', 'refused')])

    const result = await rpcResult(await post(app, bearer(secret), toolCallBody('probe_refused')))

    expect(result).toEqual({ content: [{ type: 'text', text: 'Refused for a test.' }], isError: true })
  })

  it('answers a tool that throws with internal_error, never the raw message', async () => {
    const { secret } = await personInTwoWorkspaces('mcpthrows', ['editor', 'editor'], 'editor')
    const recording = createRecordingLogger()
    const app = mcpOnlyApp([globalProbe('failing', 'throws')], recording.logger)

    const result = await rpcResult(await post(app, bearer(secret), toolCallBody('failing')))

    expect(result).toEqual({ content: [{ type: 'text', text: 'internal_error' }], isError: true })
    expect(toolCallLines(recording.lines)).toMatchObject([{ outcome: 'error' }])
  })

  it('answers 504 when an exchange outlives its deadline', async () => {
    const { secret } = await personInTwoWorkspaces('mcpslow', ['editor', 'editor'], 'editor')
    const recording = createRecordingLogger()
    const app = mcpOnlyApp([globalProbe('slow', 'slow')], recording.logger, 50)

    const response = await post(app, bearer(secret), toolCallBody('slow'))

    expect(response.status).toBe(504)
    expect(await response.json()).toEqual({ error: 'timeout' })
    expect(toolCallLines(recording.lines)).toMatchObject([{ tool: 'slow', outcome: 'timeout' }])
  })

  it('ships the workspace, read, contracting entity, coverage, search and write tools', () => {
    const services = {
      workspaces: { listForActor: () => Promise.resolve([]) },
      registry: FIXTURE_RECORD_TYPES,
      records: testRecordService(database.db),
      links: testLinkService(database.db),
      search: noSearch,
      attachments: noAttachments,
      contractingEntities: noContractingEntities,
      coverage: noCoverage,
      externalRefs: testExternalRefService(database.db, FIXTURE_RECORD_TYPES, testRecordService(database.db)),
    }

    expect(shippedMcpTools(services).map((tool) => tool.name)).toEqual([
      'workspaces_list',
      'lumen_guide',
      'types_list',
      'type_describe',
      'contracting_entities_list',
      'records_list',
      'record_get',
      'record_history',
      'record_link_history',
      'framework_coverage',
      'search',
      'record_create',
      'record_update',
      'record_archive',
      'link_create',
      'link_delete',
      'external_ref_add',
      'external_ref_remove',
    ])
    // Every write tool counts against the write limit (VEL-549), and every read tool does not.
    expect(shippedMcpTools(services).filter((tool) => !tool.readOnly).map((tool) => tool.name)).toEqual([
      'record_create',
      'record_update',
      'record_archive',
      'link_create',
      'link_delete',
      'external_ref_add',
      'external_ref_remove',
    ])
  })
})

describe('a workspace-scoped tool (VEL-543, ADR-0016)', () => {
  /** A test-only workspace tool that records the workspace it was given. */
  function workspaceProbe(seen: WorkspaceView[]): McpTool {
    return defineMcpTool({
      name: 'workspace_probe',
      scope: 'workspace',
      title: 'Workspace probe',
      description: 'A tool for tests.',
      inputShape: { note: z.string().optional() },
      readOnly: true,
      run: ({ workspace }) => {
        seen.push(workspace)
        return Promise.resolve({ kind: 'ok', value: { slug: workspace.slug } })
      },
    })
  }

  it('advertises workspace_id, refuses a missing, unknown or unreachable one alike, and resolves a reachable one', async () => {
    const team = await personInTwoWorkspaces('mcpscoped', ['viewer', 'editor'], 'editor')
    const elsewhere = await ownedWorkspace('mcpscoped-elsewhere')
    const seen: WorkspaceView[] = []
    const recording = createRecordingLogger()
    const app = mcpOnlyApp([workspaceProbe(seen)], recording.logger)

    const listed = z
      .object({ tools: z.array(z.object({ inputSchema: z.object({ properties: z.record(z.string(), z.unknown()), required: z.array(z.string()) }) })) })
      .parse(await rpcResult(await post(app, bearer(team.secret), rpcBody('tools/list'))))
    expect(listed.tools[0]?.inputSchema.required).toContain('workspace_id')

    const missing = toolErrorSchema.parse(await rpcResult(await post(app, bearer(team.secret), toolCallBody('workspace_probe'))))
    expect(missing.isError).toBe(true)

    const unknown = await rpcResult(await post(app, bearer(team.secret), toolCallBody('workspace_probe', { workspace_id: '00000000-0000-4000-8000-000000000000' })))
    const unreachable = await rpcResult(await post(app, bearer(team.secret), toolCallBody('workspace_probe', { workspace_id: elsewhere.id })))
    expect(unknown).toEqual({ content: [{ type: 'text', text: UNKNOWN_WORKSPACE_MESSAGE }], isError: true })
    expect(unreachable).toEqual(unknown)
    expect(seen).toEqual([])

    const reached = await rpcResult(await post(app, bearer(team.secret), toolCallBody('workspace_probe', { workspace_id: team.first.id, note: 'hello' })))
    expect(toolJson(reached)).toEqual({ slug: team.first.slug })
    expect(seen).toEqual([{ id: team.first.id, slug: team.first.slug, name: team.first.name, role: 'viewer' }])

    expect(toolCallLines(recording.lines).map((line) => [line.outcome, line.workspace_id])).toEqual([
      ['invalid_arguments', null],
      ['refused', null],
      ['refused', null],
      ['ok', team.first.id],
    ])
  })
})

/** A chunked body of `totalBytes` with no Content-Length, counting the bytes anyone pulled from it. */
function countedStream(totalBytes: number): { readonly body: ReadableStream<Uint8Array>; readonly pulled: () => number } {
  const chunk = new Uint8Array(64 * 1024).fill(120)
  let sent = 0

  return {
    body: new ReadableStream<Uint8Array>({
      pull: (controller) => {
        if (sent >= totalBytes) {
          controller.close()
          return
        }

        sent += chunk.length
        controller.enqueue(chunk)
      },
    }),
    pulled: () => sent,
  }
}

function levelsOf(lines: readonly string[]): readonly string[] {
  return lines.map((line) => z.object({ level: z.string() }).parse(JSON.parse(line)).level)
}

describe('VEL-543 review round 2', () => {
  it('refuses a stranger before reading any of a large chunked body', async () => {
    const app = createTestApp(database.db, silentLogger)
    const unauthenticated = countedStream(MCP_REQUEST_MAX_BYTES + 1024 * 1024)
    const foreign = countedStream(MCP_REQUEST_MAX_BYTES + 1024 * 1024)

    const refused = await app.request(MCP_PATH, { method: 'POST', headers: mcpHeaders(), body: unauthenticated.body, duplex: 'half' })
    const forbidden = await app.request(MCP_PATH, { method: 'POST', headers: mcpHeaders({ origin: 'https://evil.example' }), body: foreign.body, duplex: 'half' })

    expect(refused.status).toBe(401)
    expect(forbidden.status).toBe(403)
    // A stream may be asked for a chunk or two up front, never the whole body.
    expect(unauthenticated.pulled()).toBeLessThanOrEqual(2 * 64 * 1024)
    expect(foreign.pulled()).toBeLessThanOrEqual(2 * 64 * 1024)
  })

  it('answers an oversized chunked body from a known caller with 413 and no error-level log line', async () => {
    const recording = createRecordingLogger()
    const app = createTestApp(database.db, recording.logger)
    const { secret } = await personInTwoWorkspaces('mcpchunked', ['editor', 'editor'], 'editor')
    const oversized = countedStream(MCP_REQUEST_MAX_BYTES + 1024 * 1024)

    const response = await app.request(MCP_PATH, { method: 'POST', headers: bearer(secret), body: oversized.body, duplex: 'half' })

    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({ error: 'too_large' })
    expect(levelsOf(recording.lines)).not.toContain('error')
  })

  it('hands a tool its arguments as the SDK parsed them, so a transform runs once', async () => {
    const { secret, first } = await personInTwoWorkspaces('mcptransform', ['editor', 'editor'], 'editor')
    const doubling = defineMcpTool({
      name: 'doubling',
      scope: 'global',
      title: 'Doubling',
      description: 'A tool for tests.',
      inputShape: { count: z.string().transform(Number) },
      readOnly: true,
      run: (_context, args) => Promise.resolve({ kind: 'ok', value: { doubled: args.count * 2 } }),
    })
    const scopedDoubling = defineMcpTool({
      name: 'scoped_doubling',
      scope: 'workspace',
      title: 'Scoped doubling',
      description: 'A tool for tests.',
      inputShape: { count: z.string().transform(Number) },
      readOnly: true,
      run: ({ workspace }, args) => Promise.resolve({ kind: 'ok', value: { doubled: args.count * 2, slug: workspace.slug } }),
    })
    const app = mcpOnlyApp([doubling, scopedDoubling])

    expect(toolJson(await rpcResult(await post(app, bearer(secret), toolCallBody('doubling', { count: '21' }))))).toEqual({ doubled: 42 })
    expect(toolJson(await rpcResult(await post(app, bearer(secret), toolCallBody('scoped_doubling', { count: '4', workspace_id: first.id }))))).toEqual({
      doubled: 8,
      slug: first.slug,
    })
  })

  it('aborts the tool’s signal on a timeout, and logs the tool’s real outcome as a late line', async () => {
    const { secret } = await personInTwoWorkspaces('mcplate', ['editor', 'editor'], 'editor')
    const recording = createRecordingLogger()
    const sawAbort: boolean[] = []
    const patient = defineMcpTool({
      name: 'patient',
      scope: 'global',
      title: 'Patient',
      description: 'Waits for its signal.',
      inputShape: {},
      readOnly: true,
      run: async ({ signal }) => {
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
        sawAbort.push(signal.aborted)
        return { kind: 'ok', value: {} }
      },
    })
    const app = mcpOnlyApp([patient], recording.logger, 50)

    const response = await post(app, bearer(secret), toolCallBody('patient'))
    expect(response.status).toBe(504)

    await vi.waitFor(() => expect(toolCallLines(recording.lines)).toHaveLength(2))
    expect(sawAbort).toEqual([true])
    expect(toolCallLines(recording.lines).map((line) => line.outcome)).toEqual(['timeout', 'late_ok'])
  })

  it('logs a call the transport turned away as rejected', async () => {
    const { secret } = await personInTwoWorkspaces('mcprejected', ['editor', 'editor'], 'editor')
    const cases = [
      { headers: bearer(secret, { accept: 'application/json' }), body: toolCallBody('probe_ok'), status: 406 },
      { headers: bearer(secret, { 'content-type': 'text/plain' }), body: toolCallBody('probe_ok'), status: 415 },
      { headers: bearer(secret, { 'mcp-protocol-version': '1999-01-01' }), body: toolCallBody('probe_ok'), status: 400 },
      { headers: bearer(secret), body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'probe_ok', arguments: {} } }), status: 202 },
    ] as const

    for (const testCase of cases) {
      const recording = createRecordingLogger()
      const app = mcpOnlyApp([globalProbe('probe_ok', 'ok')], recording.logger)

      const response = await post(app, testCase.headers, testCase.body)

      expect(response.status, String(testCase.status)).toBe(testCase.status)
      expect(toolCallLines(recording.lines), String(testCase.status)).toMatchObject([{ tool: 'probe_ok', outcome: 'rejected' }])
    }
  })

  it('logs a protocol version it does not speak as a warning, not an error', async () => {
    const { secret } = await personInTwoWorkspaces('mcpversion', ['editor', 'editor'], 'editor')
    const recording = createRecordingLogger()
    const app = createTestApp(database.db, recording.logger)

    const response = await post(app, bearer(secret, { 'mcp-protocol-version': '2026-07-28' }), rpcBody('tools/list'))

    expect(response.status).toBe(400)
    expect(recording.lines.some((line) => line.includes('"mcp request refused"') && line.includes('"level":"warn"'))).toBe(true)
    expect(levelsOf(recording.lines)).not.toContain('error')
  })
})
