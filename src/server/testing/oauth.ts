import { createHash, randomBytes } from 'node:crypto'

import type { Hono } from 'hono'
import { expect } from 'vitest'
import { z } from 'zod'

import { testAuthConfig, testClientIp } from './auth.ts'
import type { SignedInPerson } from './workspaces.ts'
import { as } from './workspaces.ts'

/**
 * An MCP client's side of OAuth (VEL-550) for tests: register, authorise with
 * PKCE, approve on the consent route, swap the code for tokens. Every step
 * goes through the real routes and the real plugin.
 */

/** The one resource tokens are issued for, under the test config. */
export const TEST_MCP_RESOURCE = `${testAuthConfig.url}/mcp`

/** The issuer every authorisation response names. */
export const TEST_ISSUER = `${testAuthConfig.url}/v1/auth`

export const TEST_REDIRECT_URI = 'http://127.0.0.1:33418/callback'

const registrationSchema = z.object({ client_id: z.string().min(1) })

/** Registers a public client with open dynamic registration. Gives back its id. */
export async function registerClient(app: Hono, overrides: Readonly<Record<string, unknown>> = {}, clientIp: string = testClientIp()): Promise<string> {
  const response = await app.request('/v1/auth/oauth2/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': clientIp },
    body: JSON.stringify({
      redirect_uris: [TEST_REDIRECT_URI],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      client_name: 'Test MCP client',
      ...overrides,
    }),
  })

  expect(response.status, await response.clone().text()).toBe(201)
  return registrationSchema.parse(await response.json()).client_id
}

export interface Pkce {
  readonly verifier: string
  readonly challenge: string
}

export function newPkce(): Pkce {
  const verifier = randomBytes(32).toString('base64url')

  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

/** The query of an authorisation request, with PKCE and the MCP resource unless `overrides` says otherwise. */
export function authorizeQuery(clientId: string, pkce: Pkce, overrides: Readonly<Record<string, string | null>> = {}): URLSearchParams {
  const values: Record<string, string | null> = {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: TEST_REDIRECT_URI,
    scope: 'lumen:read lumen:write offline_access',
    state: 'test-state',
    code_challenge: pkce.challenge,
    code_challenge_method: 'S256',
    resource: TEST_MCP_RESOURCE,
    ...overrides,
  }

  return new URLSearchParams(Object.entries(values).flatMap(([key, value]) => (value === null ? [] : [[key, value]])))
}

/** Sends the browser to the authorisation endpoint, signed in as `person` when given. */
export function authorize(app: Hono, query: URLSearchParams, person: SignedInPerson | null): Promise<Response> {
  const headers: Record<string, string> = { 'x-forwarded-for': testClientIp() }

  if (person !== null) {
    headers.cookie = person.cookie
  }

  return Promise.resolve(app.request(`/v1/auth/oauth2/authorize?${query}`, { headers }))
}

/** The signed query the plugin sent the browser to the consent page with. */
export function consentQueryOf(response: Response): string {
  expect(response.status).toBe(302)
  const location = new URL(response.headers.get('location') ?? '', testAuthConfig.url)
  expect(location.pathname).toBe('/connect')

  return location.search.slice(1)
}

/** Approves on Lumen's consent route as `person`. */
export function approve(
  app: Hono,
  person: SignedInPerson,
  body: { readonly oauthQuery: string; readonly workspaceIds: readonly string[]; readonly access: 'read' | 'write' },
): Promise<Response> {
  return Promise.resolve(app.request('/v1/oauth/consent/approve', as(person, { method: 'POST', body })))
}

const redirectSchema = z.object({ redirectUrl: z.string().min(1) })

/** The code in the redirect an approval answered with, after checking state and iss. */
export async function codeOf(response: Response): Promise<string> {
  expect(response.status, await response.clone().text()).toBe(200)
  const redirect = new URL(redirectSchema.parse(await response.json()).redirectUrl)

  expect(redirect.searchParams.get('state')).toBe('test-state')
  expect(redirect.searchParams.get('iss')).toBe(TEST_ISSUER)

  const code = redirect.searchParams.get('code')

  if (code === null) {
    throw new Error(`The redirect has no code: ${redirect.toString()}`)
  }

  return code
}

/** Calls the token endpoint with a form body. */
export function tokenRequest(app: Hono, form: Readonly<Record<string, string>>): Promise<Response> {
  return Promise.resolve(
    app.request('/v1/auth/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': testClientIp() },
      body: new URLSearchParams(form).toString(),
    }),
  )
}

const tokensSchema = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1).optional(), scope: z.string() })

export type Tokens = z.infer<typeof tokensSchema>

export async function tokensOf(response: Response): Promise<Tokens> {
  expect(response.status, await response.clone().text()).toBe(200)
  return tokensSchema.parse(await response.json())
}

/** Swaps a code for tokens, as a public client with PKCE. */
export async function exchangeCode(app: Hono, clientId: string, code: string, pkce: Pkce): Promise<Tokens> {
  return tokensOf(
    await tokenRequest(app, {
      grant_type: 'authorization_code',
      code,
      code_verifier: pkce.verifier,
      redirect_uri: TEST_REDIRECT_URI,
      client_id: clientId,
      resource: TEST_MCP_RESOURCE,
    }),
  )
}

export interface ConnectedClient {
  readonly clientId: string
  readonly tokens: Tokens
}

/** The whole flow: register, authorise, approve and swap the code. */
export async function connectClient(
  app: Hono,
  person: SignedInPerson,
  approval: { readonly workspaceIds: readonly string[]; readonly access: 'read' | 'write' },
  clientId?: string,
): Promise<ConnectedClient> {
  const client = clientId ?? (await registerClient(app))
  const pkce = newPkce()
  const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(client, pkce), person))
  const code = await codeOf(await approve(app, person, { oauthQuery, ...approval }))

  return { clientId: client, tokens: await exchangeCode(app, client, code, pkce) }
}

/** The headers a Streamable HTTP client sends with a bearer token. */
export function mcpBearer(token: string): Record<string, string> {
  return { accept: 'application/json, text/event-stream', 'content-type': 'application/json', authorization: `Bearer ${token}` }
}

let nextId = 1

/** Calls one MCP tool with `token`. */
export function callTool(app: Hono, token: string, name: string, args: Readonly<Record<string, unknown>> = {}): Promise<Response> {
  return Promise.resolve(
    app.request('/mcp', { method: 'POST', headers: mcpBearer(token), body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }) }),
  )
}

const workspacesAnswerSchema = z.object({
  result: z.object({ content: z.tuple([z.object({ type: z.literal('text'), text: z.string() })]) }),
})

const workspacesSchema = z.object({ workspaces: z.array(z.object({ id: z.string(), slug: z.string(), name: z.string(), role: z.enum(['owner', 'editor', 'viewer']) })) })

/** The workspaces a token reaches, with its role in each, from `workspaces_list`. */
export async function workspacesReached(app: Hono, token: string): Promise<readonly { readonly id: string; readonly role: string }[]> {
  const response = await callTool(app, token, 'workspaces_list')

  expect(response.status, await response.clone().text()).toBe(200)
  const text = workspacesAnswerSchema.parse(await response.json()).result.content[0].text

  return workspacesSchema.parse(JSON.parse(text)).workspaces.map(({ id, role }) => ({ id, role }))
}
