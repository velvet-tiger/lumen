import { randomUUID } from 'node:crypto'

import { and, eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { OAUTH_ACCESS_TOKEN_PREFIX, OAUTH_REFRESH_TOKEN_PREFIX, oauthTokenHash } from '../auth/oauthProviderPlugin.ts'
import { reinstateAccess, revokeAccess } from '../auth/revocation.ts'
import { auditEntry, record, user, idempotencyKey, oauthRefreshToken, oauthClient, oauthClientResource, verification, oauthAccessToken, oauthConnection, oauthConnectionWorkspace, oauthConsent, workspaceMember } from '../db/schema/index.ts'
import { auditEntriesAbout, auditEntriesBy, failAuditEntries } from '../testing/audit.ts'
import { createInvitation } from '../auth/invitations.ts'
import { findPostgresError } from '../db/workspaceConstraints.ts'
import { codeWasIssued, createOAuthConnectionService } from '../services/oauthConnections.ts'
import type { OAuthAuthority } from '../auth/createAuth.ts'
import type { Database } from '../db/connection.ts'
import type { Logger } from '../logger.ts'
import { createRecordService } from '../services/records.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { createRecordingLogger } from '../testing/logger.ts'
import {
  CookieJar,
  createTestApp,
  createTestAuth,
  testSessionAccess,
  FROM_COMMAND_LINE,
  stubGoogleTokenEndpoint,
  testApiKeyService,
  testAuthConfig,
  testClientIp,
  uniqueEmail,
  workspaceClaims,
} from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import {
  approve,
  authorize,
  authorizeQuery,
  callTool,
  codeOf,
  connectClient,
  consentQueryOf,
  exchangeCode,
  newPkce,
  registerClient,
  TEST_ISSUER,
  TEST_MCP_RESOURCE,
  TEST_REDIRECT_URI,
  tokenRequest,
  workspacesReached,
} from '../testing/oauth.ts'
import type { ConnectedClient } from '../testing/oauth.ts'
import { ensureTestContractingEntity, okValue, recordCaller, startTransactionOnOwnConnection, TEST_CONTRACTING_ENTITY, waitUntilBlocking } from '../testing/records.ts'
import { addMembership, as, createTestWorkspace, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson, TestWorkspace } from '../testing/workspaces.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'

/**
 * OAuth 2.1 for MCP clients (VEL-550, ADR-0019) over HTTP, against real
 * Postgres and the real OAuth provider plugin: registration, authorisation
 * with PKCE, Lumen's consent, the token endpoint, tokens on `/mcp`, the
 * discovery documents, and connected apps.
 */

let database: TestDatabase
let app: Hono

beforeAll(async () => {
  database = await connectTestDatabase()
  await ensureTestContractingEntity(database.db)
  app = createTestApp(database.db, silentLogger)
})

afterAll(async () => {
  await database.close()
})

/** A new workspace with an owner of its own, since the database requires one before any other member. */
async function ownedWorkspace(label: string): Promise<TestWorkspace> {
  const created = await createTestWorkspace(database.db, label)
  const owner = await recordCaller(database.db, `${label}-owner`)
  await addMembership(database.db, created.id, owner.actor.account.id, 'owner')

  return created
}

/** A signed-in person with a role in each of two new workspaces. */
async function personInTwo(label: string, roles: readonly [WorkspaceRole, WorkspaceRole]) {
  const person = await signInPerson(database.db, app, label)
  const first = await ownedWorkspace(`${label}-a`)
  const second = await ownedWorkspace(`${label}-b`)
  await addMembership(database.db, first.id, person.accountId, roles[0])
  await addMembership(database.db, second.id, person.accountId, roles[1])

  return { person, first, second }
}

/**
 * Moves a rotated refresh token's replay window into the past, as 30 seconds
 * passing would. The plugin reads `rotation_replay_expires_at` from the row
 * (1.7.28, `isWithinRefreshTokenReuseInterval`), so no clock is faked.
 */
async function endReplayWindow(refreshToken: string): Promise<void> {
  const ended = await database.db
    .update(oauthRefreshToken)
    .set({ rotationReplayExpiresAt: new Date(Date.now() - 1000) })
    .where(eq(oauthRefreshToken.token, oauthTokenHash(refreshToken.slice(OAUTH_REFRESH_TOKEN_PREFIX.length))))
    .returning({ id: oauthRefreshToken.id })

  expect(ended).toHaveLength(1)
}

/** The connection a token resolves to: the one whose approval issued the token's code. */
async function connectionOfToken(accessToken: string): Promise<string | null> {
  const [token] = await database.db
    .select({ authorizationCodeId: oauthAccessToken.authorizationCodeId })
    .from(oauthAccessToken)
    .where(eq(oauthAccessToken.token, oauthTokenHash(accessToken.slice(OAUTH_ACCESS_TOKEN_PREFIX.length))))
  const codeId = token?.authorizationCodeId ?? null

  if (codeId === null) {
    return null
  }

  const [connection] = await database.db.select({ id: oauthConnection.id }).from(oauthConnection).where(eq(oauthConnection.authorizationCodeId, codeId))

  return connection?.id ?? null
}

async function liveConnections(accountId: string) {
  return database.db
    .select()
    .from(oauthConnection)
    .where(and(eq(oauthConnection.accountId, accountId)))
}

describe('the whole flow (VEL-550)', () => {
  it('registers, authorises with PKCE, asks for consent, and issues tokens bound to /mcp', async () => {
    const { person, first, second } = await personInTwo('oauth-flow', ['editor', 'owner'])
    const clientId = await registerClient(app)
    const pkce = newPkce()

    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, pkce), person))
    const consent = await app.request(`/v1/oauth/consent?query=${encodeURIComponent(oauthQuery)}`, as(person))
    expect(consent.status).toBe(200)
    expect(consent.headers.get('cache-control')).toBe('no-store')
    const view = z
      .object({
        client: z.object({ clientId: z.string(), name: z.string().nullable(), host: z.string().nullable() }),
        requestedAccess: z.string(),
        workspaces: z.array(z.object({ id: z.string(), role: z.string() })),
      })
      .parse(await consent.json())
    expect(view.client).toMatchObject({ clientId, name: 'Test MCP client', host: 'http://127.0.0.1:33418' })
    expect(view.requestedAccess).toBe('write')
    expect(view.workspaces).toEqual(expect.arrayContaining([expect.objectContaining({ id: first.id, role: 'editor' }), expect.objectContaining({ id: second.id, role: 'owner' })]))

    const code = await codeOf(await approve(app, person, { oauthQuery, workspaceIds: [first.id], access: 'write' }))
    const tokens = await exchangeCode(app, clientId, code, pkce)

    expect(tokens.access_token.startsWith(OAUTH_ACCESS_TOKEN_PREFIX)).toBe(true)
    expect(tokens.scope.split(' ').sort()).toEqual(['lumen:read', 'lumen:write', 'offline_access'])

    // Stored hashed, never in the clear, and bound to the MCP resource.
    const [row] = await database.db.select().from(oauthAccessToken).where(eq(oauthAccessToken.clientId, clientId))
    expect(row?.token).toBe(oauthTokenHash(tokens.access_token.slice(OAUTH_ACCESS_TOKEN_PREFIX.length)))
    expect(row?.token).not.toContain(tokens.access_token.slice(OAUTH_ACCESS_TOKEN_PREFIX.length))
    expect(row?.resources).toEqual([TEST_MCP_RESOURCE])
    expect(row?.userId).toBe(person.accountId)

    // Only the ticked workspace, at the lower of the person's role and editor.
    expect(await workspacesReached(app, tokens.access_token)).toEqual([{ id: first.id, role: 'editor' }])

    const [connection] = await liveConnections(person.accountId)
    expect(connection).toMatchObject({ clientId, access: 'write', revokedAt: null })
    expect(connection?.lastUsedAt).not.toBeNull()

    const entries = await auditEntriesAbout(database.db, connection?.id ?? '')
    expect(entries.map((entry) => entry.action)).toEqual(['oauth_grant.approved', 'oauth_grant.first_used'])
    expect(entries[0]).toMatchObject({ actorKind: 'account', actorAccountId: person.accountId, surface: 'ui', details: { clientId, workspaceIds: first.id, access: 'write' } })
    expect(entries[1]).toMatchObject({ actorKind: 'oauth_grant', actorAccountId: person.accountId, actorCredentialId: connection?.id, surface: 'mcp' })
  })

  it('refreshes, and refuses a refresh token used twice', async () => {
    const { person, first } = await personInTwo('oauth-refresh', ['editor', 'viewer'])
    const { clientId, tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const refreshToken = tokens.refresh_token ?? ''

    const refreshed = await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, resource: TEST_MCP_RESOURCE })
    expect(refreshed.status).toBe(200)
    const next = z.object({ access_token: z.string(), refresh_token: z.string() }).parse(await refreshed.json())
    expect(next.refresh_token).not.toBe(refreshToken)
    expect(await workspacesReached(app, next.access_token)).toEqual([{ id: first.id, role: 'viewer' }])

    // After the replay window, reuse is refused and ends the connection's whole family, the new tokens included.
    await endReplayWindow(refreshToken)
    const reused = await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, resource: TEST_MCP_RESOURCE })
    expect(reused.status).toBe(400)
    expect(await reused.json()).toMatchObject({ error: 'invalid_grant' })
    expect((await callTool(app, next.access_token, 'workspaces_list')).status).toBe(401)
  })

  it('revokes a token at the revocation endpoint', async () => {
    const { person, first } = await personInTwo('oauth-revoke-endpoint', ['editor', 'viewer'])
    const { clientId, tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })

    const revoked = await app.request('/v1/auth/oauth2/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': testClientIp() },
      body: new URLSearchParams({ token: tokens.access_token, client_id: clientId, token_type_hint: 'access_token' }).toString(),
    })

    expect(revoked.status).toBe(200)
    expect((await callTool(app, tokens.access_token, 'workspaces_list')).status).toBe(401)
  })
})

describe('the authorisation request (VEL-550)', () => {
  it('refuses a request without PKCE, with iss in the error redirect', async () => {
    const person = await signInPerson(database.db, app, 'oauth-no-pkce')
    const clientId = await registerClient(app)

    const response = await authorize(app, authorizeQuery(clientId, newPkce(), { code_challenge: null, code_challenge_method: null }), person)
    const location = new URL(response.headers.get('location') ?? '')

    expect(response.status).toBe(302)
    expect(location.origin + location.pathname).toBe(TEST_REDIRECT_URI)
    expect(location.searchParams.get('error')).toBe('invalid_request')
    expect(location.searchParams.get('iss')).toBe(TEST_ISSUER)
  })

  it('refuses the plain PKCE method', async () => {
    const person = await signInPerson(database.db, app, 'oauth-plain-pkce')
    const clientId = await registerClient(app)
    const pkce = newPkce()

    const response = await authorize(app, authorizeQuery(clientId, pkce, { code_challenge: pkce.verifier, code_challenge_method: 'plain' }), person)

    expect(new URL(response.headers.get('location') ?? '').searchParams.get('error')).toBe('invalid_request')
  })

  it('refuses a redirect URI the client did not register, without redirecting to it', async () => {
    const person = await signInPerson(database.db, app, 'oauth-wrong-redirect')
    const clientId = await registerClient(app)

    const response = await authorize(app, authorizeQuery(clientId, newPkce(), { redirect_uri: 'https://attacker.example/callback' }), person)
    const location = response.headers.get('location') ?? ''

    expect(response.status).toBe(302)
    expect(location.startsWith('https://attacker.example')).toBe(false)
    expect(new URL(location, testAuthConfig.url).searchParams.get('error')).toBe('invalid_redirect')
  })

  it('accepts a loopback redirect on another port, as RFC 8252 allows', async () => {
    const person = await signInPerson(database.db, app, 'oauth-loopback-port')
    const clientId = await registerClient(app)

    const response = await authorize(app, authorizeQuery(clientId, newPkce(), { redirect_uri: 'http://127.0.0.1:51234/callback' }), person)

    expect(new URL(response.headers.get('location') ?? '', testAuthConfig.url).pathname).toBe('/connect')
  })

  it('refuses to register a javascript:, data: or file: redirect URI', async () => {
    for (const uri of ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd']) {
      const response = await app.request('/v1/auth/oauth2/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': testClientIp() },
        body: JSON.stringify({ redirect_uris: [uri], token_endpoint_auth_method: 'none', client_name: 'Bad client' }),
      })

      expect(response.status, uri).toBe(400)
    }
  })

  it('refuses a resource other than /mcp', async () => {
    const person = await signInPerson(database.db, app, 'oauth-other-resource')
    const clientId = await registerClient(app)

    const response = await authorize(app, authorizeQuery(clientId, newPkce(), { resource: 'https://elsewhere.example/api' }), person)

    expect(new URL(response.headers.get('location') ?? '', testAuthConfig.url).searchParams.get('error')).toBe('invalid_target')
  })

  it('sends a signed-out person to the sign-in and consent page', async () => {
    const clientId = await registerClient(app)

    const response = await authorize(app, authorizeQuery(clientId, newPkce()), null)
    const location = new URL(response.headers.get('location') ?? '', testAuthConfig.url)

    expect(response.status).toBe(302)
    expect(location.pathname).toBe('/connect')
    expect(location.searchParams.get('sig')).not.toBeNull()
  })

  it('limits open registration per client IP', async () => {
    const clientIp = testClientIp()
    const statuses: number[] = []

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const response = await app.request('/v1/auth/oauth2/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': clientIp },
        body: JSON.stringify({ redirect_uris: [TEST_REDIRECT_URI], token_endpoint_auth_method: 'none', client_name: 'Flood' }),
      })
      statuses.push(response.status)
    }

    expect(statuses.slice(0, 5)).toEqual([201, 201, 201, 201, 201])
    expect(statuses[5]).toBe(429)
  })
})

describe('the token endpoint (VEL-550)', () => {
  async function codeFor(label: string) {
    const { person, first } = await personInTwo(label, ['editor', 'viewer'])
    const clientId = await registerClient(app)
    const pkce = newPkce()
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, pkce), person))
    const code = await codeOf(await approve(app, person, { oauthQuery, workspaceIds: [first.id], access: 'read' }))

    return { clientId, pkce, code }
  }

  it('refuses a wrong PKCE verifier', async () => {
    const { clientId, code } = await codeFor('oauth-wrong-verifier')

    const response = await tokenRequest(app, {
      grant_type: 'authorization_code',
      code,
      code_verifier: newPkce().verifier,
      redirect_uri: TEST_REDIRECT_URI,
      client_id: clientId,
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_grant' })
  })

  it('refuses a code without its verifier', async () => {
    const { clientId, code } = await codeFor('oauth-missing-verifier')

    const response = await tokenRequest(app, { grant_type: 'authorization_code', code, redirect_uri: TEST_REDIRECT_URI, client_id: clientId })

    expect(response.status).toBe(400)
  })

  it('refuses a code used twice', async () => {
    const { clientId, pkce, code } = await codeFor('oauth-reused-code')
    await exchangeCode(app, clientId, code, pkce)

    const again = await tokenRequest(app, {
      grant_type: 'authorization_code',
      code,
      code_verifier: pkce.verifier,
      redirect_uri: TEST_REDIRECT_URI,
      client_id: clientId,
    })

    expect(again.status).toBe(400)
    expect(await again.json()).toMatchObject({ error: 'invalid_grant' })
  })

  it('refuses an expired code', async () => {
    const { clientId, pkce, code } = await codeFor('oauth-expired-code')
    // The code's verification row is keyed by the code's hash; expire it in place.
    await database.db.update(verification).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(verification.identifier, oauthTokenHash(code)))

    const response = await tokenRequest(app, {
      grant_type: 'authorization_code',
      code,
      code_verifier: pkce.verifier,
      redirect_uri: TEST_REDIRECT_URI,
      client_id: clientId,
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_grant' })
  })

  it('refuses a code with a different redirect URI', async () => {
    const { clientId, pkce, code } = await codeFor('oauth-token-redirect')

    const response = await tokenRequest(app, {
      grant_type: 'authorization_code',
      code,
      code_verifier: pkce.verifier,
      redirect_uri: 'http://127.0.0.1:33418/elsewhere',
      client_id: clientId,
    })

    expect(response.status).toBe(400)
  })

  it('issues no client credentials grant', async () => {
    const clientId = await registerClient(app)

    const response = await tokenRequest(app, { grant_type: 'client_credentials', client_id: clientId })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'unsupported_grant_type' })
  })
})

describe('tokens on /mcp (VEL-550)', () => {
  it('refuses a token bound to a key (DPoP cnf), which /mcp cannot check', async () => {
    const { person, first } = await personInTwo('oauth-dpop', ['editor', 'viewer'])
    const { tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const hash = oauthTokenHash(tokens.access_token.slice(OAUTH_ACCESS_TOKEN_PREFIX.length))
    await database.db.update(oauthAccessToken).set({ confirmation: { jkt: 'thumbprint' } }).where(eq(oauthAccessToken.token, hash))

    const response = await callTool(app, tokens.access_token, 'workspaces_list')

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain('error="invalid_token"')
  })

  it('refuses an expired token', async () => {
    const { person, first } = await personInTwo('oauth-expired-token', ['editor', 'viewer'])
    const { tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const hash = oauthTokenHash(tokens.access_token.slice(OAUTH_ACCESS_TOKEN_PREFIX.length))
    await database.db.update(oauthAccessToken).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(oauthAccessToken.token, hash))

    expect((await callTool(app, tokens.access_token, 'workspaces_list')).status).toBe(401)
  })

  it('refuses an OAuth token on /v1: it works on /mcp only', async () => {
    const { person, first } = await personInTwo('oauth-not-v1', ['editor', 'viewer'])
    const { tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'write' })

    const response = await app.request(`/v1/workspaces/${first.slug}/records?type=vendor`, { headers: { authorization: `Bearer ${tokens.access_token}` } })

    expect(response.status).toBe(401)
  })

  it('refuses an OAuth token on the rail sections, which only a session or an API key reaches', async () => {
    const { person, first } = await personInTwo('oauth-not-sections', ['editor', 'viewer'])
    const { tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })

    const response = await app.request('/v1/sections', { headers: { authorization: `Bearer ${tokens.access_token}` } })

    expect(response.status).toBe(401)
  })

  it('answers 403 insufficient_scope when a read token calls a write tool', async () => {
    const { person, first } = await personInTwo('oauth-read-write-tool', ['editor', 'viewer'])
    const { tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })

    const response = await callTool(app, tokens.access_token, 'record_archive', { workspace_id: first.id, record_id: 'anything', expected_revision: 1 })

    expect(response.status).toBe(403)
    expect(response.headers.get('www-authenticate')).toBe(
      'Bearer realm="lumen", error="insufficient_scope", scope="lumen:read lumen:write offline_access", resource_metadata="http://localhost/.well-known/oauth-protected-resource/mcp"',
    )
  })

  it('keeps a viewer a viewer with write access', async () => {
    const { person, first, second } = await personInTwo('oauth-viewer-write', ['viewer', 'owner'])
    const { tokens } = await connectClient(app, person, { workspaceIds: [first.id, second.id], access: 'write' })

    const reached = await workspacesReached(app, tokens.access_token)

    expect(reached).toEqual(expect.arrayContaining([{ id: first.id, role: 'viewer' }, { id: second.id, role: 'editor' }]))
    expect(reached).toHaveLength(2)
  })

  it('leaves an unticked workspace unreachable', async () => {
    const { person, first, second } = await personInTwo('oauth-unticked', ['editor', 'editor'])
    const { tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'write' })

    expect(await workspacesReached(app, tokens.access_token)).toEqual([{ id: first.id, role: 'editor' }])

    const response = await callTool(app, tokens.access_token, 'records_list', { workspace_id: second.id, type: 'vendor' })
    const body = z.object({ result: z.object({ isError: z.literal(true) }) }).safeParse(await response.json())
    expect(body.success).toBe(true)
  })

  it('loses a workspace the person is removed from, and keeps the rest', async () => {
    const { person, first, second } = await personInTwo('oauth-removed', ['editor', 'editor'])
    const { tokens } = await connectClient(app, person, { workspaceIds: [first.id, second.id], access: 'read' })

    await database.db.delete(workspaceMember).where(and(eq(workspaceMember.workspaceId, first.id), eq(workspaceMember.userId, person.accountId)))

    expect(await workspacesReached(app, tokens.access_token)).toEqual([{ id: second.id, role: 'viewer' }])
  })

  it('stops a token once the person’s access is revoked, and starts it again on reinstatement', async () => {
    const { person, first } = await personInTwo('oauth-person-revoked', ['editor', 'viewer'])
    // A refreshed token outlives the browser session, which revoking ends.
    const { clientId, tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const refreshed = z
      .object({ access_token: z.string() })
      .parse(await (await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token ?? '', client_id: clientId })).json())

    await revokeAccess(database.db, { ...FROM_COMMAND_LINE, email: person.email, now: new Date(), allowedDomains: testAuthConfig.allowedDomains })
    expect((await callTool(app, refreshed.access_token, 'workspaces_list')).status).toBe(401)

    await reinstateAccess(database.db, { ...FROM_COMMAND_LINE, email: person.email })
    expect(await workspacesReached(app, refreshed.access_token)).toEqual([{ id: first.id, role: 'viewer' }])
  })

  it('still accepts API keys on /mcp', async () => {
    const { person, first } = await personInTwo('oauth-key-still', ['editor', 'viewer'])
    const caller = { actor: { kind: 'account' as const, account: { id: person.accountId, name: 'Key person', email: person.email } }, surface: 'ui' as const }
    const created = await testApiKeyService(database.db).createMine(caller, { name: 'Still works', role: 'viewer' })

    if (created.kind === 'refused') {
      throw new Error(created.refusal)
    }

    expect(await workspacesReached(app, created.value.secret)).toEqual(expect.arrayContaining([{ id: first.id, role: 'viewer' }]))
  })
})

describe('consent (VEL-550)', () => {
  async function consentFor(label: string) {
    const world = await personInTwo(label, ['editor', 'viewer'])
    const clientId = await registerClient(app)
    const pkce = newPkce()
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, pkce), world.person))

    return { ...world, clientId, pkce, oauthQuery }
  }

  it('refuses a workspace the person is not a member of', async () => {
    const { person, first, oauthQuery } = await consentFor('oauth-stranger-workspace')
    const stranger = await ownedWorkspace('oauth-stranger')

    const response = await approve(app, person, { oauthQuery, workspaceIds: [first.id, stranger.id], access: 'read' })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_input' })
    expect(await liveConnections(person.accountId)).toEqual([])
  })

  it('refuses an empty choice of workspaces', async () => {
    const { person, oauthQuery } = await consentFor('oauth-no-workspaces')

    const response = await approve(app, person, { oauthQuery, workspaceIds: [], access: 'read' })

    expect(response.status).toBe(400)
    expect(await liveConnections(person.accountId)).toEqual([])
  })

  it('refuses write access when the client asked to read only', async () => {
    const { person, first } = await personInTwo('oauth-read-only-asked', ['editor', 'viewer'])
    const clientId = await registerClient(app)
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, newPkce(), { scope: 'lumen:read offline_access' }), person))

    const response = await approve(app, person, { oauthQuery, workspaceIds: [first.id], access: 'write' })

    expect(response.status).toBe(400)
  })

  it('refuses a changed signed query', async () => {
    const { person, first, oauthQuery } = await consentFor('oauth-tampered')
    const tampered = oauthQuery.replace('lumen%3Aread', 'lumen%3Aadmin')

    const response = await approve(app, person, { oauthQuery: tampered, workspaceIds: [first.id], access: 'read' })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'request_expired' })
  })

  it('refuses, before writing anything, a request without the /mcp resource', async () => {
    const { person, first } = await personInTwo('oauth-no-resource', ['editor', 'viewer'])
    const clientId = await registerClient(app)
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, newPkce(), { resource: null }), person))

    const consent = await app.request(`/v1/oauth/consent?query=${encodeURIComponent(oauthQuery)}`, as(person))
    const response = await approve(app, person, { oauthQuery, workspaceIds: [first.id], access: 'read' })

    expect(consent.status).toBe(400)
    expect(await consent.json()).toMatchObject({ error: 'wrong_resource' })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'wrong_resource' })
    expect(await liveConnections(person.accountId)).toEqual([])
    expect(await auditEntriesBy(database.db, person.accountId).then((entries) => entries.filter((entry) => entry.action === 'oauth_grant.approved'))).toEqual([])
  })

  it('refuses a request that asks for a fresh sign-in', async () => {
    const { person, first } = await personInTwo('oauth-prompt-login', ['editor', 'viewer'])
    const clientId = await registerClient(app)

    for (const extra of [{ max_age: '0' }, { prompt: 'consent login' }]) {
      // A request that asks for a sign-in reaches /connect before any consent; its query is signed all the same.
      const response = await authorize(app, authorizeQuery(clientId, newPkce(), extra), person)
      const oauthQuery = new URL(response.headers.get('location') ?? '', testAuthConfig.url).search.slice(1)

      const approved = await approve(app, person, { oauthQuery, workspaceIds: [first.id], access: 'read' })

      expect(approved.status, JSON.stringify(extra)).toBe(400)
      expect(await approved.json()).toMatchObject({ error: 'unsupported_prompt' })
    }

    expect(await liveConnections(person.accountId)).toEqual([])
  })

  it('refuses a request that asks for no Lumen access', async () => {
    const { person } = await personInTwo('oauth-no-lumen-scope', ['editor', 'viewer'])
    const clientId = await registerClient(app)
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, newPkce(), { scope: 'offline_access' }), person))

    const consent = await app.request(`/v1/oauth/consent?query=${encodeURIComponent(oauthQuery)}`, as(person))

    expect(await consent.json()).toMatchObject({ error: 'no_lumen_access' })
  })

  it('denies: sends the browser back with access_denied and records nothing', async () => {
    const { person, oauthQuery } = await consentFor('oauth-deny')

    const response = await app.request('/v1/oauth/consent/deny', as(person, { method: 'POST', body: { oauthQuery } }))
    const redirect = new URL(z.object({ redirectUrl: z.string() }).parse(await response.json()).redirectUrl)

    expect(response.status).toBe(200)
    expect(redirect.searchParams.get('error')).toBe('access_denied')
    expect(redirect.searchParams.get('state')).toBe('test-state')
    expect(redirect.searchParams.get('iss')).toBe(TEST_ISSUER)
    expect(await liveConnections(person.accountId)).toEqual([])
  })

  it('records nothing when the audit entry cannot be written', async () => {
    const { person, first, oauthQuery } = await consentFor('oauth-audit-fails')
    const restore = await failAuditEntries(database.db, { action: 'oauth_grant.approved' })

    try {
      const response = await approve(app, person, { oauthQuery, workspaceIds: [first.id], access: 'read' })

      expect(response.status).toBe(500)
    } finally {
      await restore()
    }

    expect(await liveConnections(person.accountId)).toEqual([])
    // The plugin's consent, written before the approval failed, is gone too, so the client cannot skip /connect.
    expect(await database.db.select().from(oauthConsent).where(eq(oauthConsent.userId, person.accountId))).toEqual([])
  })

  it('keeps each approval as its own connection: a second approval of the same client leaves the first working', async () => {
    const { person, first, second } = await personInTwo('oauth-two-approvals', ['editor', 'editor'])
    const a = await connectClient(app, person, { workspaceIds: [first.id], access: 'write' })
    const b = await connectClient(app, person, { workspaceIds: [second.id], access: 'read' }, a.clientId)

    expect(await workspacesReached(app, a.tokens.access_token)).toEqual([{ id: first.id, role: 'editor' }])
    expect(await workspacesReached(app, b.tokens.access_token)).toEqual([{ id: second.id, role: 'viewer' }])
    const rows = await liveConnections(person.accountId)
    expect(rows.filter((row) => row.revokedAt === null)).toHaveLength(2)
  })

  it('revokes one connection and leaves the other working', async () => {
    const { person, first, second } = await personInTwo('oauth-revoke-one', ['editor', 'editor'])
    const a = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const b = await connectClient(app, person, { workspaceIds: [second.id], access: 'read' }, a.clientId)
    const connectionA = await connectionOfToken(a.tokens.access_token)

    expect((await app.request(`/v1/oauth/connections/${connectionA}`, as(person, { method: 'DELETE' }))).status).toBe(204)

    expect((await callTool(app, a.tokens.access_token, 'workspaces_list')).status).toBe(401)
    expect((await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: a.tokens.refresh_token ?? '', client_id: a.clientId })).status).toBe(400)
    expect(await workspacesReached(app, b.tokens.access_token)).toEqual([{ id: second.id, role: 'viewer' }])
    const refreshedB = await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: b.tokens.refresh_token ?? '', client_id: a.clientId, resource: TEST_MCP_RESOURCE })
    expect(refreshedB.status).toBe(200)
  })

  it('keeps a refreshed token under the connection that approved it', async () => {
    const { person, first, second } = await personInTwo('oauth-refresh-stays', ['editor', 'editor'])
    const a = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const b = await connectClient(app, person, { workspaceIds: [second.id], access: 'write' }, a.clientId)
    const connectionA = await connectionOfToken(a.tokens.access_token)

    const refreshed = z
      .object({ access_token: z.string() })
      .parse(await (await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: a.tokens.refresh_token ?? '', client_id: a.clientId, resource: TEST_MCP_RESOURCE })).json())

    expect(await connectionOfToken(refreshed.access_token)).toBe(connectionA)
    expect(await workspacesReached(app, refreshed.access_token)).toEqual([{ id: first.id, role: 'viewer' }])
    expect(await workspacesReached(app, b.tokens.access_token)).toEqual([{ id: second.id, role: 'editor' }])
  })

  it('never lets a code issued under one approval act under another', async () => {
    const { person, first, second } = await personInTwo('oauth-code-binding', ['editor', 'editor'])
    const clientId = await registerClient(app)
    // Approval A issues a code that is held back, then approval B is given and used.
    const pkceA = newPkce()
    const queryA = consentQueryOf(await authorize(app, authorizeQuery(clientId, pkceA), person))
    const codeA = await codeOf(await approve(app, person, { oauthQuery: queryA, workspaceIds: [first.id], access: 'read' }))
    const b = await connectClient(app, person, { workspaceIds: [second.id], access: 'write' }, clientId)
    const connectionA = (await liveConnections(person.accountId)).find((row) => row.authorizationCodeId === oauthTokenHash(codeA))?.id ?? ''

    const tokensA = await exchangeCode(app, clientId, codeA, pkceA)
    expect(await workspacesReached(app, tokensA.access_token)).toEqual([{ id: first.id, role: 'viewer' }])

    // Revoking A ends A's code's tokens; B's are untouched.
    expect((await app.request(`/v1/oauth/connections/${connectionA}`, as(person, { method: 'DELETE' }))).status).toBe(204)
    expect((await callTool(app, tokensA.access_token, 'workspaces_list')).status).toBe(401)
    expect(await workspacesReached(app, b.tokens.access_token)).toEqual([{ id: second.id, role: 'editor' }])
  })

  it('refuses a token whose code no approval recorded', async () => {
    const { person, first } = await personInTwo('oauth-unbound-code', ['editor', 'viewer'])
    const { tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const hash = oauthTokenHash(tokens.access_token.slice(OAUTH_ACCESS_TOKEN_PREFIX.length))
    await database.db.update(oauthAccessToken).set({ authorizationCodeId: 'not-a-recorded-code' }).where(eq(oauthAccessToken.token, hash))

    expect((await callTool(app, tokens.access_token, 'workspaces_list')).status).toBe(401)
  })
})

describe('connected apps (VEL-550)', () => {
  const listSchema = z.object({
    connections: z.array(
      z.object({
        id: z.string(),
        client: z.object({ clientId: z.string(), name: z.string().nullable(), host: z.string().nullable() }),
        access: z.string(),
        workspaces: z.array(z.object({ id: z.string(), name: z.string() })),
        lastUsedAt: z.string().nullable(),
      }),
    ),
  })

  it('lists the person’s own connections', async () => {
    const { person, first } = await personInTwo('oauth-list', ['editor', 'viewer'])
    const { clientId } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })

    const response = await app.request('/v1/oauth/connections', as(person))
    const { connections } = listSchema.parse(await response.json())

    expect(response.status).toBe(200)
    expect(connections).toHaveLength(1)
    expect(connections[0]).toMatchObject({ client: { clientId, name: 'Test MCP client' }, access: 'read', workspaces: [{ id: first.id, name: first.name }] })
  })

  it('revokes a connection: its tokens stop at once, and the client must ask again', async () => {
    const { person, first } = await personInTwo('oauth-revoke', ['editor', 'viewer'])
    const { clientId, tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const [connection] = await liveConnections(person.accountId)

    const response = await app.request(`/v1/oauth/connections/${connection?.id ?? ''}`, as(person, { method: 'DELETE' }))

    expect(response.status).toBe(204)
    expect((await callTool(app, tokens.access_token, 'workspaces_list')).status).toBe(401)
    expect((await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token ?? '', client_id: clientId })).status).toBe(400)
    expect(listSchema.parse(await (await app.request('/v1/oauth/connections', as(person))).json()).connections).toEqual([])
    expect((await auditEntriesAbout(database.db, connection?.id ?? '')).map((entry) => entry.action)).toContain('oauth_grant.revoked')

    // The stored consent is gone, so the next authorisation asks again.
    const again = await authorize(app, authorizeQuery(clientId, newPkce()), person)
    expect(new URL(again.headers.get('location') ?? '', testAuthConfig.url).pathname).toBe('/connect')
  })

  it('answers 404 for another person’s connection, and changes nothing', async () => {
    const owner = await personInTwo('oauth-isolation-owner', ['editor', 'viewer'])
    const stranger: SignedInPerson = await signInPerson(database.db, app, 'oauth-isolation-stranger')
    const { tokens } = await connectClient(app, owner.person, { workspaceIds: [owner.first.id], access: 'read' })
    const [connection] = await liveConnections(owner.person.accountId)

    const response = await app.request(`/v1/oauth/connections/${connection?.id ?? ''}`, as(stranger, { method: 'DELETE' }))

    expect(response.status).toBe(404)
    expect(listSchema.parse(await (await app.request('/v1/oauth/connections', as(stranger))).json()).connections).toEqual([])
    expect(await workspacesReached(app, tokens.access_token)).toEqual([{ id: owner.first.id, role: 'viewer' }])
  })

  it('refuses an API key and an OAuth token on the session-only routes', async () => {
    const { person, first } = await personInTwo('oauth-session-only', ['editor', 'viewer'])
    const { tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const caller = { actor: { kind: 'account' as const, account: { id: person.accountId, name: 'Session only', email: person.email } }, surface: 'ui' as const }
    const key = await testApiKeyService(database.db).createMine(caller, { name: 'Not here', role: 'viewer' })

    if (key.kind === 'refused') {
      throw new Error(key.refusal)
    }

    for (const secret of [key.value.secret, tokens.access_token]) {
      for (const [method, path] of [
        ['GET', '/v1/oauth/connections'],
        ['GET', '/v1/oauth/consent?query=x'],
        ['POST', '/v1/oauth/consent/approve'],
        ['POST', '/v1/oauth/consent/deny'],
        ['DELETE', '/v1/oauth/connections/anything'],
      ] as const) {
        const headers = { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }
        const response = await app.request(path, method === 'GET' ? { method, headers } : { method, headers, body: '{}' })

        expect(response.status, `${method} ${path}`).toBe(401)
      }
    }
  })

  it('refuses a cross-origin approve', async () => {
    const { person, first } = await personInTwo('oauth-cross-origin', ['editor', 'viewer'])
    const clientId = await registerClient(app)
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, newPkce()), person))

    const response = await app.request('/v1/oauth/consent/approve', {
      method: 'POST',
      headers: { cookie: person.cookie, origin: 'https://attacker.example', 'content-type': 'application/json' },
      body: JSON.stringify({ oauthQuery, workspaceIds: [first.id], access: 'read' }),
    })

    expect(response.status).toBe(403)
    expect(await liveConnections(person.accountId)).toEqual([])
  })
})

describe('discovery (VEL-550)', () => {
  const resourceSchema = z.object({
    resource: z.string(),
    authorization_servers: z.array(z.string()),
    scopes_supported: z.array(z.string()),
    bearer_methods_supported: z.array(z.string()),
  })

  it('serves the protected resource metadata for /mcp at both paths', async () => {
    for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
      const response = await app.request(path)

      expect(response.status, path).toBe(200)
      expect(resourceSchema.parse(await response.json())).toEqual({
        resource: TEST_MCP_RESOURCE,
        authorization_servers: [TEST_ISSUER],
        scopes_supported: ['lumen:read', 'lumen:write', 'offline_access'],
        bearer_methods_supported: ['header'],
      })
    }
  })

  it('serves authorisation server metadata whose issuer matches the iss it sends', async () => {
    for (const path of ['/.well-known/oauth-authorization-server/v1/auth', '/.well-known/oauth-authorization-server']) {
      const response = await app.request(path)
      const metadata = z.record(z.string(), z.unknown()).parse(await response.json())

      expect(response.status, path).toBe(200)
      expect(metadata).toMatchObject({
        issuer: TEST_ISSUER,
        authorization_endpoint: `${TEST_ISSUER}/oauth2/authorize`,
        token_endpoint: `${TEST_ISSUER}/oauth2/token`,
        registration_endpoint: `${TEST_ISSUER}/oauth2/register`,
        revocation_endpoint: `${TEST_ISSUER}/oauth2/revoke`,
        code_challenge_methods_supported: ['S256'],
        authorization_response_iss_parameter_supported: true,
        client_id_metadata_document_supported: true,
        grant_types_supported: ['authorization_code', 'refresh_token'],
      })
      // The introspection endpoint is closed, so it is not advertised.
      expect(metadata.introspection_endpoint).toBeUndefined()
    }
  })

  it('serves the metadata from the configured public URL, never the request Host', async () => {
    const response = await app.request('/.well-known/oauth-protected-resource/mcp', { headers: { host: 'attacker.example', 'x-forwarded-host': 'attacker.example' } })

    expect(resourceSchema.parse(await response.json()).resource).toBe(TEST_MCP_RESOURCE)
  })

  it('closes the plugin paths Lumen does not use', async () => {
    for (const path of ['/v1/auth/oauth2/consent', '/v1/auth/oauth2/introspect', '/v1/auth/oauth2/get-clients', '/v1/auth/oauth2/create-client', '/v1/auth/oauth2/userinfo']) {
      const response = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })

      expect(response.status, path).toBe(404)
    }
  })

  it('names the resource metadata in the /mcp challenge', async () => {
    const response = await app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' })

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe(
      'Bearer realm="lumen", resource_metadata="http://localhost/.well-known/oauth-protected-resource/mcp", scope="lumen:read lumen:write offline_access"',
    )
  })
})

describe('the connection tables', () => {
  it('allows several live connections per person and client, each bound to its own code', async () => {
    const { person, first } = await personInTwo('oauth-several', ['editor', 'viewer'])
    const { clientId } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })

    await database.db.insert(oauthConnection).values({ id: `second-${clientId}`, accountId: person.accountId, clientId, access: 'read', createdAt: new Date(), authorizationCodeId: `code-${clientId}` })
    await expect(
      database.db.insert(oauthConnection).values({ id: `third-${clientId}`, accountId: person.accountId, clientId, access: 'read', createdAt: new Date(), authorizationCodeId: `code-${clientId}` }),
    ).rejects.toThrow()
    expect(await database.db.select().from(oauthConnectionWorkspace).where(eq(oauthConnectionWorkspace.workspaceId, first.id))).toHaveLength(1)
    expect(await database.db.select().from(auditEntry).where(eq(auditEntry.action, 'oauth_grant.approved'))).not.toHaveLength(0)
  })
})

describe('the host a person approves (VEL-550 security review, fix round 1)', () => {
  const hostSchema = z.object({ client: z.object({ host: z.string().nullable() }) })

  it('refuses to register redirect URIs on more than one host: the reviewers’ probe', async () => {
    const response = await app.request('/v1/auth/oauth2/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': testClientIp() },
      body: JSON.stringify({
        redirect_uris: ['x-claude://claude.ai/callback', 'https://evil.example/cb'],
        token_endpoint_auth_method: 'none',
        client_name: 'Probe',
      }),
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_redirect_uri' })
  })

  it('accepts loopback redirects on several ports as one host', async () => {
    await registerClient(app, { redirect_uris: ['http://127.0.0.1:33418/callback', 'http://localhost:4000/callback', 'http://[::1]:5000/callback'] })
  })

  it('never sends a code to a second host, even for a client registered before the rule', async () => {
    const { person, first } = await personInTwo('oauth-probe', ['editor', 'viewer'])
    const clientId = `probe-${testClientIp()}`
    await database.db.insert(oauthClient).values({
      id: clientId,
      clientId,
      name: 'Probe',
      redirectUris: ['x-claude://claude.ai/callback', 'https://evil.example/cb'],
      tokenEndpointAuthMethod: 'none',
      applicationType: 'native',
      grantTypes: ['authorization_code', 'refresh_token'],
      responseTypes: ['code'],
      scopes: ['lumen:read', 'lumen:write', 'offline_access'],
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await database.db.insert(oauthClientResource).values({ id: `${clientId}-mcp`, clientId, resourceId: TEST_MCP_RESOURCE, createdAt: new Date() })

    for (const redirect of ['x-claude://claude.ai/callback', 'https://evil.example/cb']) {
      const response = await authorize(app, authorizeQuery(clientId, newPkce(), { redirect_uri: redirect }), person)
      const location = response.headers.get('location') ?? ''

      expect(location.startsWith('https://evil.example'), redirect).toBe(false)
      expect(new URL(location, testAuthConfig.url).searchParams.get('error'), redirect).toBe('invalid_redirect')
    }

    expect(await liveConnections(person.accountId)).toEqual([])
    void first
  })

  it('asks again on every authorisation: no stored consent lets a client skip /connect', async () => {
    const { person, first } = await personInTwo('oauth-no-skip', ['editor', 'viewer'])
    const { clientId, tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })

    expect(await database.db.select().from(oauthConsent).where(eq(oauthConsent.userId, person.accountId))).toEqual([])
    const again = await authorize(app, authorizeQuery(clientId, newPkce()), person)
    expect(new URL(again.headers.get('location') ?? '', testAuthConfig.url).pathname).toBe('/connect')

    // Refresh does not need the plugin's consent.
    const refreshed = await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token ?? '', client_id: clientId, resource: TEST_MCP_RESOURCE })
    expect(refreshed.status).toBe(200)
  })

  it('shows a private-use scheme with its scheme, on consent and on Connected apps', async () => {
    const { person, first } = await personInTwo('oauth-scheme-host', ['editor', 'viewer'])
    const redirect = 'x-claude://claude.ai/callback'
    const clientId = await registerClient(app, { redirect_uris: [redirect] })
    const pkce = newPkce()
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, pkce, { redirect_uri: redirect }), person))

    const consent = await app.request(`/v1/oauth/consent?query=${encodeURIComponent(oauthQuery)}`, as(person))
    expect(hostSchema.parse(await consent.json()).client.host).toBe('x-claude://claude.ai')

    expect((await approve(app, person, { oauthQuery, workspaceIds: [first.id], access: 'read' })).status).toBe(200)
    const list = z.object({ connections: z.array(hostSchema) }).parse(await (await app.request('/v1/oauth/connections', as(person))).json())
    expect(list.connections.map((connection) => connection.client.host)).toEqual(['x-claude://claude.ai'])
  })
})

describe('refresh tokens with the challenge’s scope (VEL-550 fix round 1, H2)', () => {
  it('a client asking for exactly the 401 challenge’s scope gets a refresh token that works after the person signs out', async () => {
    const { person, first } = await personInTwo('oauth-challenge-scope', ['editor', 'viewer'])
    const challenge = (await app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).headers.get('www-authenticate') ?? ''
    const scope = /scope="([^"]+)"/u.exec(challenge)?.[1] ?? ''
    expect(scope).toBe('lumen:read lumen:write offline_access')

    const clientId = await registerClient(app)
    const pkce = newPkce()
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, pkce, { scope }), person))
    const code = await codeOf(await approve(app, person, { oauthQuery, workspaceIds: [first.id], access: 'read' }))
    const tokens = await exchangeCode(app, clientId, code, pkce)
    expect(tokens.refresh_token).toBeDefined()

    const signedOut = await app.request('/v1/auth/sign-out', { method: 'POST', headers: { cookie: person.cookie, origin: testAuthConfig.url, 'content-type': 'application/json' }, body: '{}' })
    expect(signedOut.status).toBe(200)

    const refreshed = await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token ?? '', client_id: clientId, resource: TEST_MCP_RESOURCE })
    expect(refreshed.status).toBe(200)
    const next = z.object({ access_token: z.string() }).parse(await refreshed.json())
    expect(await workspacesReached(app, next.access_token)).toEqual([{ id: first.id, role: 'viewer' }])
  })

  it('gives a request with no scope the same set', async () => {
    const { person, first } = await personInTwo('oauth-no-scope', ['editor', 'viewer'])
    const clientId = await registerClient(app)
    const pkce = newPkce()
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, pkce, { scope: null }), person))
    const code = await codeOf(await approve(app, person, { oauthQuery, workspaceIds: [first.id], access: 'write' }))

    const tokens = await exchangeCode(app, clientId, code, pkce)

    expect(tokens.scope.split(' ').sort()).toEqual(['lumen:read', 'lumen:write', 'offline_access'])
    expect(tokens.refresh_token).toBeDefined()
  })

  it('without offline_access: no refresh token, and signing out ends the access token at once', async () => {
    const { person, first } = await personInTwo('oauth-no-offline', ['editor', 'viewer'])
    const clientId = await registerClient(app)
    const pkce = newPkce()
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, pkce, { scope: 'lumen:read' }), person))
    const code = await codeOf(await approve(app, person, { oauthQuery, workspaceIds: [first.id], access: 'read' }))
    const tokens = await exchangeCode(app, clientId, code, pkce)

    await app.request('/v1/auth/sign-out', { method: 'POST', headers: { cookie: person.cookie, origin: testAuthConfig.url, 'content-type': 'application/json' }, body: '{}' })

    expect(tokens.refresh_token).toBeUndefined()
    const [row] = await database.db.select().from(oauthAccessToken).where(eq(oauthAccessToken.clientId, clientId))
    // Measured: signing out revokes the session's access tokens at once, so the client stops.
    expect(row?.revoked).not.toBeNull()
    expect((await callTool(app, tokens.access_token, 'workspaces_list')).status).toBe(401)
  })
})

describe('approvals that fail (VEL-550 fix round 1, M2)', () => {
  it('leaves the old connection working, and records nothing, when the plugin refuses after Allow', async () => {
    const { person, first, second } = await personInTwo('oauth-plugin-refuses', ['editor', 'editor'])
    const before = await connectClient(app, person, { workspaceIds: [first.id], access: 'write' })
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(before.clientId, newPkce()), person))
    const auth = createTestAuth(database.db, silentLogger)
    const refusing = createOAuthConnectionService({
      db: database.db,
      oauth: { readConsentRequest: auth.oauth.readConsentRequest, completeConsent: () => Promise.resolve({ kind: 'refused', error: 'invalid_request' }) },
      mcpResource: TEST_MCP_RESOURCE,
      access: testSessionAccess(database.db),
      now: () => new Date(),
      logger: silentLogger,
    })
    const caller = { actor: { kind: 'account' as const, account: { id: person.accountId, name: 'Refused', email: person.email } }, surface: 'ui' as const }
    const approvedBefore = (await auditEntriesBy(database.db, person.accountId)).filter((entry) => entry.action === 'oauth_grant.approved').length

    const outcome = await refusing.approve(caller, { headers: new Headers({ cookie: person.cookie }) }, { oauthQuery, workspaceIds: [second.id], access: 'read' })

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'consent_refused' })
    expect(await workspacesReached(app, before.tokens.access_token)).toEqual([{ id: first.id, role: 'editor' }])
    expect((await auditEntriesBy(database.db, person.accountId)).filter((entry) => entry.action === 'oauth_grant.approved')).toHaveLength(approvedBefore)
  })

  it('lets two approvals of the same client at once both stand, each with its own connection', async () => {
    const { person, first, second } = await personInTwo('oauth-race', ['editor', 'viewer'])
    const clientId = await registerClient(app)
    const queryA = consentQueryOf(await authorize(app, authorizeQuery(clientId, newPkce()), person))
    const queryB = consentQueryOf(await authorize(app, authorizeQuery(clientId, newPkce()), person))

    const responses = await Promise.all([
      approve(app, person, { oauthQuery: queryA, workspaceIds: [first.id], access: 'read' }),
      approve(app, person, { oauthQuery: queryB, workspaceIds: [second.id], access: 'read' }),
    ])

    expect(responses.map((response) => response.status)).toEqual([200, 200])
    expect((await liveConnections(person.accountId)).filter((row) => row.revokedAt === null)).toHaveLength(2)
    expect(await database.db.select().from(oauthConsent).where(eq(oauthConsent.userId, person.accountId))).toEqual([])
  })
})

describe('discovery, fix round 1 (M3, L1)', () => {
  it('advertises no DPoP, and lets a public client revoke with no authentication', async () => {
    const metadata = z.record(z.string(), z.unknown()).parse(await (await app.request('/.well-known/oauth-authorization-server/v1/auth')).json())

    expect(Object.keys(metadata).filter((key) => key.startsWith('dpop_'))).toEqual([])
    expect(metadata.revocation_endpoint_auth_methods_supported).toEqual(expect.arrayContaining(['none']))
  })
})

describe('open registration caps (VEL-550 fix round 1, L2)', () => {
  function register(body: Readonly<Record<string, unknown>>) {
    return app.request('/v1/auth/oauth2/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': testClientIp() },
      body: JSON.stringify({ redirect_uris: [TEST_REDIRECT_URI], token_endpoint_auth_method: 'none', ...body }),
    })
  }

  it('refuses long names and URIs, too many redirect URIs or contacts, and a large body', async () => {
    const cases: readonly Readonly<Record<string, unknown>>[] = [
      { client_name: 'x'.repeat(201) },
      { redirect_uris: [`http://127.0.0.1:1/${'a'.repeat(2_000)}`] },
      { redirect_uris: Array.from({ length: 11 }, (_, index) => `http://127.0.0.1:${index + 1000}/cb`) },
      { contacts: Array.from({ length: 11 }, (_, index) => `c${index}@example.com`) },
      { software_statement: 'x'.repeat(8_193) },
    ]

    for (const body of cases) {
      const response = await register(body)
      expect(response.status, Object.keys(body).join()).toBe(400)
      expect(await response.json()).toMatchObject({ error: 'invalid_client_metadata' })
    }

    expect((await register({ client_name: 'x', logo_uri: `https://example.com/${'a'.repeat(20_000)}` })).status).toBe(413)
  })
})

describe('the idempotency key trigger (VEL-550 fix round 1, L4)', () => {
  it('deletes a connection’s idempotency keys with the connection', async () => {
    const { person, first } = await personInTwo('oauth-idem-trigger', ['editor', 'viewer'])
    await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const [connection] = await liveConnections(person.accountId)
    const connectionId = connection?.id ?? ''
    await database.db.insert(idempotencyKey).values({
      credentialId: connectionId,
      key: 'trigger-check',
      operation: 'record.create',
      argumentsHash: '0'.repeat(64),
      recordId: 'any',
      workspaceId: first.id,
      createdAt: new Date(),
    })

    await database.db.delete(oauthConnection).where(eq(oauthConnection.id, connectionId))

    expect(await database.db.select().from(idempotencyKey).where(eq(idempotencyKey.credentialId, connectionId))).toEqual([])
  })
})


describe('signing in from the consent page (VEL-550)', () => {
  it('sends a refused sign-in back to /connect with the signed query and the reason', async () => {
    const email = uniqueEmail('oauth-sign-in-refused')
    const clientId = await registerClient(app)
    const signedOut = await authorize(app, authorizeQuery(clientId, newPkce()), null)
    const oauthQuery = new URL(signedOut.headers.get('location') ?? '', testAuthConfig.url).search.slice(1)
    const clientIp = testClientIp()
    const jar = new CookieJar()

    const start = await app.request('/v1/auth/sign-in/social', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: testAuthConfig.url, 'x-forwarded-for': clientIp },
      body: JSON.stringify({ provider: 'google', callbackURL: '/', errorCallbackURL: `/connect?${oauthQuery}`, oauth_query: oauthQuery }),
    })
    expect(start.status).toBe(200)
    jar.store(start)
    const state = new URL(z.object({ url: z.string() }).parse(await start.json()).url).searchParams.get('state') ?? ''

    // Not invited, so the sign-in gate refuses it.
    stubGoogleTokenEndpoint(workspaceClaims(email))
    try {
      const callback = await app.request(`/v1/auth/callback/google?code=test-code&state=${encodeURIComponent(state)}`, {
        headers: { cookie: jar.header(), 'x-forwarded-for': clientIp, accept: 'text/html', 'sec-fetch-mode': 'navigate' },
      })
      const location = new URL(callback.headers.get('location') ?? '', testAuthConfig.url)

      expect(location.pathname).toBe('/connect')
      expect(location.searchParams.get('client_id')).toBe(clientId)
      expect(location.searchParams.get('sig')).not.toBeNull()
      expect(location.searchParams.get('error')).not.toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('carries the authorisation request through Google sign-in and back to consent', async () => {
    const email = uniqueEmail('oauth-sign-in')
    await createInvitation(database.db, { email, invitedBy: null })
    const clientId = await registerClient(app)
    const signedOut = await authorize(app, authorizeQuery(clientId, newPkce()), null)
    const oauthQuery = new URL(signedOut.headers.get('location') ?? '', testAuthConfig.url).search.slice(1)
    const clientIp = testClientIp()
    const jar = new CookieJar()

    const start = await app.request('/v1/auth/sign-in/social', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: testAuthConfig.url, 'x-forwarded-for': clientIp },
      body: JSON.stringify({ provider: 'google', callbackURL: '/', errorCallbackURL: '/', oauth_query: oauthQuery }),
    })
    expect(start.status).toBe(200)
    jar.store(start)
    const state = new URL(z.object({ url: z.string() }).parse(await start.json()).url).searchParams.get('state') ?? ''

    stubGoogleTokenEndpoint(workspaceClaims(email))
    try {
      const callback = await app.request(`/v1/auth/callback/google?code=test-code&state=${encodeURIComponent(state)}`, {
        headers: { cookie: jar.header(), 'x-forwarded-for': clientIp, accept: 'text/html', 'sec-fetch-mode': 'navigate' },
      })
      const location = new URL(callback.headers.get('location') ?? '', testAuthConfig.url)

      expect(callback.status).toBe(302)
      expect(location.pathname).toBe('/connect')
      expect(location.searchParams.get('client_id')).toBe(clientId)
      expect(location.searchParams.get('sig')).not.toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('fix round 2 (VEL-550)', () => {
  /** A Person in `workspace` to own its records, written with the production types by a new owner there (ADR-0031). */
  async function ownerPerson(label: string, workspace: TestWorkspace) {
    const workspaceOwner = await recordCaller(database.db, `${label}-workspace-owner`)
    await addMembership(database.db, workspace.id, workspaceOwner.actor.account.id, 'owner')

    return okValue(
      await createRecordService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() }).create(workspaceOwner, workspace.slug, {
        type: 'person',
        title: `Owner ${label}`,
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail(`${label}-owner`) },
        classification: 'personal_information',
      }),
    )
  }

  it('steps up from read to write with exactly the 403 challenge’s scope, and keeps a working refresh token', async () => {
    const { person, first } = await personInTwo('oauth-step-up', ['editor', 'viewer'])
    const owner = await ownerPerson('oauth-step-up', first)
    const clientId = await registerClient(app)
    const readPkce = newPkce()
    const readQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, readPkce, { scope: 'lumen:read offline_access' }), person))
    const readTokens = await exchangeCode(app, clientId, await codeOf(await approve(app, person, { oauthQuery: readQuery, workspaceIds: [first.id], access: 'read' })), readPkce)
    const vendor = {
      workspace_id: first.id,
      type: 'vendor',
      title: `Step-up vendor ${randomUUID()}`,
      status: 'active',
      owner_id: owner.id,
      body: '# Step-up\n\nWhat we buy from them.',
      fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01' },
      classification: 'internal',
      change_summary: 'Add a vendor after stepping up',
      sources: ['VEL-550'],
      idempotency_key: randomUUID(),
    }

    const refusedWrite = await callTool(app, readTokens.access_token, 'record_create', vendor)
    expect(refusedWrite.status).toBe(403)
    const scope = /scope="([^"]+)"/u.exec(refusedWrite.headers.get('www-authenticate') ?? '')?.[1] ?? ''
    expect(scope).toBe('lumen:read lumen:write offline_access')

    const writePkce = newPkce()
    const writeQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, writePkce, { scope }), person))
    const writeTokens = await exchangeCode(app, clientId, await codeOf(await approve(app, person, { oauthQuery: writeQuery, workspaceIds: [first.id], access: 'write' })), writePkce)
    expect(writeTokens.refresh_token).toBeDefined()

    const refreshed = await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: writeTokens.refresh_token ?? '', client_id: clientId, resource: TEST_MCP_RESOURCE })
    expect(refreshed.status).toBe(200)
    const next = z.object({ access_token: z.string(), scope: z.string() }).parse(await refreshed.json())
    expect(next.scope.split(' ')).toContain('lumen:write')

    const written = await callTool(app, next.access_token, 'record_create', vendor)
    expect(written.status).toBe(200)
    const body = z.object({ result: z.object({ isError: z.boolean().optional() }) }).parse(await written.json())
    expect(body.result.isError).not.toBe(true)
    expect(await database.db.select().from(record).where(eq(record.title, vendor.title))).toHaveLength(1)

    // The step-up is a new connection. The earlier read connection keeps its own reach, read only, until revoked.
    expect(await workspacesReached(app, readTokens.access_token)).toEqual([{ id: first.id, role: 'viewer' }])
    expect((await callTool(app, readTokens.access_token, 'record_create', { ...vendor, idempotency_key: randomUUID() })).status).toBe(403)
    expect((await liveConnections(person.accountId)).filter((row) => row.revokedAt === null).map((row) => row.access).sort()).toEqual(['read', 'write'])
  })

  function refusingService(completeConsent: OAuthAuthority['completeConsent'], db: Database = database.db, logger: Logger = silentLogger) {
    const auth = createTestAuth(database.db, silentLogger)

    return createOAuthConnectionService({
      db,
      oauth: { readConsentRequest: auth.oauth.readConsentRequest, completeConsent },
      mcpResource: TEST_MCP_RESOURCE,
      access: testSessionAccess(database.db),
      now: () => new Date(),
      logger,
    })
  }

  /** A code stored as the plugin stores one it issued to `accountId` for `clientId`, for a plugin double to answer with. */
  async function issuedCode(accountId: string, clientId: string): Promise<string> {
    const code = randomUUID().replaceAll('-', '')
    await database.db.insert(verification).values({
      id: randomUUID(),
      identifier: oauthTokenHash(code),
      value: JSON.stringify({ type: 'authorization_code', userId: accountId, query: { client_id: clientId, redirect_uri: TEST_REDIRECT_URI } }),
      expiresAt: new Date(Date.now() + 600_000),
    })

    return code
  }

  function callerOf(person: SignedInPerson) {
    return { actor: { kind: 'account' as const, account: { id: person.accountId, name: 'Person', email: person.email } }, surface: 'ui' as const }
  }

  /** A plugin consent row for the person and client, as the plugin writes before it issues a code. */
  async function pluginConsent(accountId: string, clientId: string): Promise<void> {
    await database.db.insert(oauthConsent).values({ id: randomUUID(), clientId, userId: accountId, scopes: ['lumen:read'], createdAt: new Date(), updatedAt: new Date() })
  }

  it('refuses with not_found, not 500, when the client was deleted while it was being approved', async () => {
    const { person, first } = await personInTwo('oauth-client-gone', ['editor', 'viewer'])
    const clientId = await registerClient(app)
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, newPkce()), person))
    const service = refusingService(async () => {
      const code = await issuedCode(person.accountId, clientId)
      // The purge job got there first. The code's row is in `verification`, which does not reference the client.
      await database.db.delete(oauthClient).where(eq(oauthClient.clientId, clientId))
      return { kind: 'redirect', url: `${TEST_REDIRECT_URI}?code=${code}&state=test-state` }
    })

    const outcome = await service.approve(callerOf(person), { headers: new Headers({ cookie: person.cookie }) }, { oauthQuery, workspaceIds: [first.id], access: 'read' })

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'not_found' })
    expect(await liveConnections(person.accountId)).toEqual([])
  })

  it('deletes the plugin consent when the plugin throws after storing it, and rethrows', async () => {
    const { person, first } = await personInTwo('oauth-plugin-throws', ['editor', 'viewer'])
    const clientId = await registerClient(app)
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, newPkce()), person))
    const service = refusingService(async () => {
      await pluginConsent(person.accountId, clientId)
      throw new Error('plugin failed after storing consent')
    })

    await expect(service.approve(callerOf(person), { headers: new Headers({ cookie: person.cookie }) }, { oauthQuery, workspaceIds: [first.id], access: 'read' })).rejects.toThrow(
      'plugin failed after storing consent',
    )
    expect(await database.db.select().from(oauthConsent).where(eq(oauthConsent.userId, person.accountId))).toEqual([])
  })

  it('keeps the approval’s own error, and logs both, when the consent cleanup fails too', async () => {
    const { person, first } = await personInTwo('oauth-cleanup-fails', ['editor', 'viewer'])
    const clientId = await registerClient(app)
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, newPkce()), person))
    const { logger, lines } = createRecordingLogger()
    // The approval's transaction fails (audit refused), and every delete of oauth_consent fails.
    const restoreAudit = await failAuditEntries(database.db, { action: 'oauth_grant.approved' })
    const failingDeletes = new Proxy(database.db, {
      get(target, property, receiver) {
        if (property === 'delete') {
          return (table: unknown) => {
            if (table === oauthConsent) {
              throw new Error('cleanup failed')
            }

            return target.delete(table as Parameters<typeof target.delete>[0])
          }
        }

        return Reflect.get(target, property, receiver) as unknown
      },
    })
    const service = refusingService(async () => ({ kind: 'redirect', url: `${TEST_REDIRECT_URI}?code=${await issuedCode(person.accountId, clientId)}&state=test-state` }), failingDeletes, logger)

    try {
      await expect(service.approve(callerOf(person), { headers: new Headers({ cookie: person.cookie }) }, { oauthQuery, workspaceIds: [first.id], access: 'read' })).rejects.toThrow(
        /audit entry refused|oauth_grant/u,
      )
    } finally {
      await restoreAudit()
    }

    const logged = lines.find((line) => line.includes('could not delete the plugin consent'))
    expect(logged).toContain('cleanup failed')
    expect(logged).toContain(clientId)
    expect(logged).not.toContain(person.email)
  })
})

describe('a client registered by a person who is later deleted (VEL-550 fix round 3)', () => {
  it('keeps the client, with no owner, and another person’s connection to it keeps working', async () => {
    const registrant = await signInPerson(database.db, app, 'oauth-registrant')
    const { person, first } = await personInTwo('oauth-registrant-other', ['editor', 'viewer'])
    const registered = await app.request('/v1/auth/oauth2/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': testClientIp(), cookie: registrant.cookie, origin: testAuthConfig.url },
      body: JSON.stringify({ redirect_uris: [TEST_REDIRECT_URI], token_endpoint_auth_method: 'none', client_name: 'Registered while signed in' }),
    })
    expect(registered.status).toBe(201)
    const clientId = z.object({ client_id: z.string() }).parse(await registered.json()).client_id
    const [owned] = await database.db.select({ userId: oauthClient.userId }).from(oauthClient).where(eq(oauthClient.clientId, clientId))
    expect(owned?.userId).toBe(registrant.accountId)
    const { tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' }, clientId)

    await database.db.delete(user).where(eq(user.id, registrant.accountId))

    const [kept] = await database.db.select({ userId: oauthClient.userId }).from(oauthClient).where(eq(oauthClient.clientId, clientId))
    expect(kept).toEqual({ userId: null })
    expect(await workspacesReached(app, tokens.access_token)).toEqual([{ id: first.id, role: 'viewer' }])
  })
})

describe('after the owner decisions, review fixes (VEL-550)', () => {
  const listSchema = z.object({ connections: z.array(z.object({ id: z.string(), status: z.enum(['live', 'ended']) })) })

  async function listed(person: SignedInPerson) {
    return listSchema.parse(await (await app.request('/v1/oauth/connections', as(person))).json()).connections
  }

  const refreshAnswer = z.object({ access_token: z.string(), refresh_token: z.string() })

  async function refresh(refreshToken: string, clientId: string) {
    return tokenRequest(app, { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, resource: TEST_MCP_RESOURCE })
  }

  async function revokeRefresh(refreshToken: string, clientId: string) {
    return app.request('/v1/auth/oauth2/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': testClientIp() },
      body: new URLSearchParams({ token: refreshToken, client_id: clientId, token_type_hint: 'refresh_token' }).toString(),
    })
  }

  /** The authorisation code hash a connection's tokens carry, read from one of its access tokens. */
  async function codeOfToken(accessToken: string): Promise<string> {
    const [token] = await database.db
      .select({ authorizationCodeId: oauthAccessToken.authorizationCodeId })
      .from(oauthAccessToken)
      .where(eq(oauthAccessToken.token, oauthTokenHash(accessToken.slice(OAUTH_ACCESS_TOKEN_PREFIX.length))))
    expect(token?.authorizationCodeId).toEqual(expect.any(String))

    return token?.authorizationCodeId ?? ''
  }

  async function refreshRowsOfCode(codeId: string): Promise<number> {
    return (await database.db.select({ id: oauthRefreshToken.id }).from(oauthRefreshToken).where(eq(oauthRefreshToken.authorizationCodeId, codeId))).length
  }

  /** B still works: its access token reaches its workspace, and its refresh token refreshes into a working one. */
  async function expectStillWorking(b: ConnectedClient, workspaceId: string) {
    expect(await workspacesReached(app, b.tokens.access_token)).toEqual([{ id: workspaceId, role: 'viewer' }])
    const refreshed = await refresh(b.tokens.refresh_token ?? '', b.clientId)
    expect(refreshed.status).toBe(200)
    expect(await workspacesReached(app, refreshAnswer.parse(await refreshed.json()).access_token)).toEqual([{ id: workspaceId, role: 'viewer' }])
  }

  // VEL-582: the plugin's family wipe is scoped to the reused token's connection by the patch in
  // packages/better-auth-oauth-provider/lumen.patch. Without it these tests fail on connection B.
  it('reusing a rotated refresh token after the window ends only that connection: another connection to the same client keeps working', async () => {
    const { person, first, second } = await personInTwo('oauth-family-wipe', ['editor', 'editor'])
    const a = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const b = await connectClient(app, person, { workspaceIds: [second.id], access: 'read' }, a.clientId)
    const aConnection = await connectionOfToken(a.tokens.access_token)
    const bConnection = await connectionOfToken(b.tokens.access_token)

    const rotated = await refresh(a.tokens.refresh_token ?? '', a.clientId)
    expect(rotated.status).toBe(200)
    const aNext = refreshAnswer.parse(await rotated.json())
    // Reuse after the 30-second replay window.
    await endReplayWindow(a.tokens.refresh_token ?? '')
    expect((await refresh(a.tokens.refresh_token ?? '', a.clientId)).status).toBe(400)

    // A's whole family ends: the rotated refresh token and its access token.
    expect((await callTool(app, aNext.access_token, 'workspaces_list')).status).toBe(401)
    expect((await refresh(aNext.refresh_token, a.clientId)).status).toBe(400)
    // B, a second approval of the same client by the same person, keeps working.
    await expectStillWorking(b, second.id)

    const connections = await listed(person)
    expect(connections.map((connection) => [connection.id, connection.status])).toEqual([
      [bConnection, 'live'],
      [aConnection, 'ended'],
    ])
  })

  it('revoking an already-rotated refresh token at the revocation endpoint ends only that connection', async () => {
    const { person, first, second } = await personInTwo('oauth-revoke-rotated', ['editor', 'editor'])
    const a = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const b = await connectClient(app, person, { workspaceIds: [second.id], access: 'read' }, a.clientId)
    const rotated = await refresh(a.tokens.refresh_token ?? '', a.clientId)
    expect(rotated.status).toBe(200)
    const aNext = refreshAnswer.parse(await rotated.json())

    const revoked = await revokeRefresh(a.tokens.refresh_token ?? '', a.clientId)

    expect(revoked.status).toBe(400)
    expect((await callTool(app, aNext.access_token, 'workspaces_list')).status).toBe(401)
    expect((await refresh(aNext.refresh_token, a.clientId)).status).toBe(400)
    await expectStillWorking(b, second.id)
  })

  it('revoking an already-revoked refresh token at the revocation endpoint ends only that connection', async () => {
    const { person, first, second } = await personInTwo('oauth-revoke-twice', ['editor', 'editor'])
    const a = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const b = await connectClient(app, person, { workspaceIds: [second.id], access: 'read' }, a.clientId)
    const aCode = await codeOfToken(a.tokens.access_token)
    const bCode = await codeOfToken(b.tokens.access_token)

    // The first revoke of a live refresh token marks it revoked and keeps the row.
    expect((await revokeRefresh(a.tokens.refresh_token ?? '', a.clientId)).status).toBe(200)
    expect(await refreshRowsOfCode(aCode)).toBe(1)

    // Revoking it again takes the plugin's already-revoked path, which ends the family.
    expect((await revokeRefresh(a.tokens.refresh_token ?? '', a.clientId)).status).toBe(400)

    expect(await refreshRowsOfCode(aCode)).toBe(0)
    expect(await refreshRowsOfCode(bCode)).toBe(1)
    await expectStillWorking(b, second.id)
  })

  it('losing the race to revoke a live refresh token ends only that connection', async () => {
    const { person, first, second } = await personInTwo('oauth-revoke-race', ['editor', 'editor'])
    const a = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const b = await connectClient(app, person, { workspaceIds: [second.id], access: 'read' }, a.clientId)
    const aCode = await codeOfToken(a.tokens.access_token)
    const bCode = await codeOfToken(b.tokens.access_token)

    // Another revoke of A's token, held before its commit. The request below still reads the token as live, then waits on this row.
    const { promise: released, resolve: release } = Promise.withResolvers<void>()
    const { promise: written, resolve: announceWritten } = Promise.withResolvers<void>()
    const winner = await startTransactionOnOwnConnection(database.db, async (tx) => {
      await tx.update(oauthRefreshToken).set({ revoked: new Date() }).where(eq(oauthRefreshToken.authorizationCodeId, aCode))
      announceWritten()
      await released
    })
    await written
    const loser = revokeRefresh(a.tokens.refresh_token ?? '', a.clientId)

    try {
      await waitUntilBlocking(database.db, winner.pid)
    } finally {
      release()
      await winner.done
    }

    expect((await loser).status).toBe(400)
    expect(await refreshRowsOfCode(aCode)).toBe(0)
    expect(await refreshRowsOfCode(bCode)).toBe(1)
    await expectStillWorking(b, second.id)
  })

  it('still ends every refresh-linked token of the person and client when the reused token carries no code', async () => {
    const { person, first, second } = await personInTwo('oauth-family-wipe-unbound', ['editor', 'editor'])
    const a = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const b = await connectClient(app, person, { workspaceIds: [second.id], access: 'read' }, a.clientId)
    expect((await refresh(a.tokens.refresh_token ?? '', a.clientId)).status).toBe(200)
    // Lumen never issues such a row (migration 0027 deleted the last ones), so it is made here directly.
    // The patch falls back to the plugin's own (client, user) wipe for it.
    await database.db
      .update(oauthRefreshToken)
      .set({ authorizationCodeId: null })
      .where(eq(oauthRefreshToken.token, oauthTokenHash((a.tokens.refresh_token ?? '').slice(OAUTH_REFRESH_TOKEN_PREFIX.length))))
    await endReplayWindow(a.tokens.refresh_token ?? '')

    expect((await refresh(a.tokens.refresh_token ?? '', a.clientId)).status).toBe(400)

    expect((await callTool(app, b.tokens.access_token, 'workspaces_list')).status).toBe(401)
    expect((await refresh(b.tokens.refresh_token ?? '', a.clientId)).status).toBe(400)
    expect((await listed(person)).map((connection) => connection.status)).toEqual(['ended', 'ended'])
  })

  it('revoking a live refresh token at the revocation endpoint ends only that token, and the other connection keeps working', async () => {
    const { person, first, second } = await personInTwo('oauth-revoke-live-refresh', ['editor', 'editor'])
    const a = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const b = await connectClient(app, person, { workspaceIds: [second.id], access: 'read' }, a.clientId)

    const revoked = await app.request('/v1/auth/oauth2/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': testClientIp() },
      body: new URLSearchParams({ token: a.tokens.refresh_token ?? '', client_id: a.clientId, token_type_hint: 'refresh_token' }).toString(),
    })

    expect(revoked.status).toBe(200)
    // A's own access token, linked to that refresh token, ends with it.
    expect((await callTool(app, a.tokens.access_token, 'workspaces_list')).status).toBe(401)
    expect(await workspacesReached(app, b.tokens.access_token)).toEqual([{ id: second.id, role: 'viewer' }])
    expect((await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: b.tokens.refresh_token ?? '', client_id: a.clientId, resource: TEST_MCP_RESOURCE })).status).toBe(200)
  })

  it('shows a connection whose code is not yet exchanged as live, and lists live ones first', async () => {
    const { person, first, second } = await personInTwo('oauth-status-order', ['editor', 'editor'])
    const clientId = await registerClient(app)
    const ended = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' }, clientId)
    // End the first connection's tokens directly, as their expiry would.
    await database.db.update(oauthAccessToken).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(oauthAccessToken.clientId, clientId))
    await database.db.update(oauthRefreshToken).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(oauthRefreshToken.clientId, clientId))
    const pending = consentQueryOf(await authorize(app, authorizeQuery(clientId, newPkce()), person))
    await codeOf(await approve(app, person, { oauthQuery: pending, workspaceIds: [second.id], access: 'read' }))

    const connections = await listed(person)

    expect(connections.map((connection) => connection.status)).toEqual(['live', 'ended'])
    expect(connections[1]?.id).toBe(await connectionOfToken(ended.tokens.access_token))
  })

  it('deletes a held-back code on revoke, so it can no longer be swapped for tokens', async () => {
    const { person, first } = await personInTwo('oauth-revoke-code', ['editor', 'viewer'])
    const clientId = await registerClient(app)
    const pkce = newPkce()
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, pkce), person))
    const code = await codeOf(await approve(app, person, { oauthQuery, workspaceIds: [first.id], access: 'read' }))
    const connection = (await liveConnections(person.accountId)).find((row) => row.authorizationCodeId === oauthTokenHash(code))

    expect((await app.request(`/v1/oauth/connections/${connection?.id ?? ''}`, as(person, { method: 'DELETE' }))).status).toBe(204)

    const exchanged = await tokenRequest(app, { grant_type: 'authorization_code', code, code_verifier: pkce.verifier, redirect_uri: TEST_REDIRECT_URI, client_id: clientId })
    expect(exchanged.status).toBe(400)
    expect(await exchanged.json()).toMatchObject({ error: 'invalid_grant' })
  })

  it('refuses a code in the plugin’s answer that the plugin did not issue to this person, and records nothing', async () => {
    const { person, first } = await personInTwo('oauth-forged-code', ['editor', 'viewer'])
    const clientId = await registerClient(app)
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, newPkce()), person))
    const auth = createTestAuth(database.db, silentLogger)
    const forging = createOAuthConnectionService({
      db: database.db,
      oauth: { readConsentRequest: auth.oauth.readConsentRequest, completeConsent: () => Promise.resolve({ kind: 'redirect', url: `${TEST_REDIRECT_URI}?code=forged&state=test-state` }) },
      mcpResource: TEST_MCP_RESOURCE,
      access: testSessionAccess(database.db),
      now: () => new Date(),
      logger: silentLogger,
    })
    const caller = { actor: { kind: 'account' as const, account: { id: person.accountId, name: 'Forged', email: person.email } }, surface: 'ui' as const }

    const outcome = await forging.approve(caller, { headers: new Headers({ cookie: person.cookie }) }, { oauthQuery, workspaceIds: [first.id], access: 'read' })

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'consent_refused' })
    expect(await liveConnections(person.accountId)).toEqual([])
  })

  it('checks a code was issued to this person for this client', async () => {
    const { person } = await personInTwo('oauth-code-check', ['editor', 'viewer'])
    const stranger = await signInPerson(database.db, app, 'oauth-code-check-stranger')
    const clientId = await registerClient(app)
    const pkce = newPkce()
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, pkce), person))
    const auth = createTestAuth(database.db, silentLogger)
    const finished = await auth.oauth.completeConsent({ headers: new Headers({ cookie: person.cookie }) }, { oauthQuery, accept: true, scope: null })
    const code = finished.kind === 'redirect' ? (new URL(finished.url).searchParams.get('code') ?? '') : ''
    const now = new Date()

    expect(await codeWasIssued(database.db, { authorizationCodeId: oauthTokenHash(code), accountId: person.accountId, clientId, now })).toBe(true)
    expect(await codeWasIssued(database.db, { authorizationCodeId: oauthTokenHash(code), accountId: stranger.accountId, clientId, now })).toBe(false)
    expect(await codeWasIssued(database.db, { authorizationCodeId: oauthTokenHash(code), accountId: person.accountId, clientId: 'another-client', now })).toBe(false)
    expect(await codeWasIssued(database.db, { authorizationCodeId: oauthTokenHash('forged'), accountId: person.accountId, clientId, now })).toBe(false)
    expect(await codeWasIssued(database.db, { authorizationCodeId: oauthTokenHash(code), accountId: person.accountId, clientId, now: new Date(now.getTime() + 3_600_000) })).toBe(false)
  })

  it('refuses a token whose authorizationCodeId is null on /mcp', async () => {
    const { person, first } = await personInTwo('oauth-null-code', ['editor', 'viewer'])
    const { tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const hash = oauthTokenHash(tokens.access_token.slice(OAUTH_ACCESS_TOKEN_PREFIX.length))
    await database.db.update(oauthAccessToken).set({ authorizationCodeId: null }).where(eq(oauthAccessToken.token, hash))

    const response = await callTool(app, tokens.access_token, 'workspaces_list')

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain('error="invalid_token"')
  })

  it('keeps every live connection bound to a code (migration 0026)', async () => {
    const person = await signInPerson(database.db, app, 'oauth-bound-check')
    const clientId = await registerClient(app)

    const refusal = await database.db
      .insert(oauthConnection)
      .values({ id: `unbound-${clientId}`, accountId: person.accountId, clientId, access: 'read', createdAt: new Date() })
      .then(
        () => null,
        (error: unknown) => findPostgresError(error),
      )
    expect(refusal?.code).toBe('23514')
    expect(refusal?.constraint_name).toBe('oauth_connection_bound_check')
    await database.db.insert(oauthConnection).values({ id: `revoked-${clientId}`, accountId: person.accountId, clientId, access: 'read', createdAt: new Date(), revokedAt: new Date() })
  })
})

describe('the refresh replay window (VEL-550, owner decision 2026-12-01)', () => {
  const refreshAnswer = z.object({ access_token: z.string(), refresh_token: z.string(), scope: z.string() })

  it('answers a retry of the same refresh within 30 seconds with the same tokens, and ends nothing', async () => {
    const { person, first, second } = await personInTwo('oauth-replay', ['editor', 'editor'])
    const a = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const b = await connectClient(app, person, { workspaceIds: [second.id], access: 'read' }, a.clientId)
    const request = { grant_type: 'refresh_token', refresh_token: a.tokens.refresh_token ?? '', client_id: a.clientId, resource: TEST_MCP_RESOURCE }

    const firstAnswer = refreshAnswer.parse(await (await tokenRequest(app, request)).json())
    const retry = await tokenRequest(app, request)

    expect(retry.status).toBe(200)
    const replayed = refreshAnswer.parse(await retry.json())
    expect(replayed.access_token).toBe(firstAnswer.access_token)
    expect(replayed.refresh_token).toBe(firstAnswer.refresh_token)
    // The replayed tokens descend from A's code, so they act under A.
    expect(await connectionOfToken(replayed.access_token)).toBe(await connectionOfToken(a.tokens.access_token))
    expect(await workspacesReached(app, replayed.access_token)).toEqual([{ id: first.id, role: 'viewer' }])
    // No wipe: B keeps working, and the replayed refresh token still refreshes.
    expect(await workspacesReached(app, b.tokens.access_token)).toEqual([{ id: second.id, role: 'viewer' }])
    expect((await tokenRequest(app, { ...request, refresh_token: replayed.refresh_token })).status).toBe(200)
  })

  it('refuses a retry within the window that asks for other scopes, without ending other connections', async () => {
    const { person, first, second } = await personInTwo('oauth-replay-mismatch', ['editor', 'editor'])
    const a = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const b = await connectClient(app, person, { workspaceIds: [second.id], access: 'read' }, a.clientId)

    const firstAnswer = refreshAnswer.parse(
      await (await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: a.tokens.refresh_token ?? '', client_id: a.clientId, resource: TEST_MCP_RESOURCE })).json(),
    )
    // The same refresh again, asking for fewer scopes: not the same request, so no replay. (Leaving out
    // `resource` is the same request: the plugin falls back to the refresh token's own resources.)
    const mismatched = await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: a.tokens.refresh_token ?? '', client_id: a.clientId, resource: TEST_MCP_RESOURCE, scope: 'lumen:read' })

    expect(mismatched.status).toBe(400)
    expect(await mismatched.json()).toMatchObject({ error: 'invalid_grant' })
    expect(await workspacesReached(app, b.tokens.access_token)).toEqual([{ id: second.id, role: 'viewer' }])
    // A's own first answer still works: nothing was ended.
    expect((await callTool(app, firstAnswer.access_token, 'workspaces_list')).status).toBe(200)
    expect((await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: firstAnswer.refresh_token, client_id: a.clientId, resource: TEST_MCP_RESOURCE })).status).toBe(200)
  })

  it('answers a retry within the window that leaves out the resource with the same tokens', async () => {
    const { person, first } = await personInTwo('oauth-replay-no-resource', ['editor', 'viewer'])
    const a = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })

    const firstAnswer = refreshAnswer.parse(
      await (await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: a.tokens.refresh_token ?? '', client_id: a.clientId, resource: TEST_MCP_RESOURCE })).json(),
    )
    const retry = await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: a.tokens.refresh_token ?? '', client_id: a.clientId })

    expect(retry.status).toBe(200)
    expect(refreshAnswer.parse(await retry.json()).access_token).toBe(firstAnswer.access_token)
  })

  it('refuses a retry within the window for another resource with invalid_target, and ends nothing', async () => {
    const { person, first, second } = await personInTwo('oauth-replay-resource', ['editor', 'editor'])
    const a = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const b = await connectClient(app, person, { workspaceIds: [second.id], access: 'read' }, a.clientId)
    const firstAnswer = refreshAnswer.parse(
      await (await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: a.tokens.refresh_token ?? '', client_id: a.clientId, resource: TEST_MCP_RESOURCE })).json(),
    )

    const other = await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: a.tokens.refresh_token ?? '', client_id: a.clientId, resource: 'https://elsewhere.example/api' })

    expect(other.status).toBe(400)
    expect(await other.json()).toMatchObject({ error: 'invalid_target' })
    expect((await callTool(app, firstAnswer.access_token, 'workspaces_list')).status).toBe(200)
    expect(await workspacesReached(app, b.tokens.access_token)).toEqual([{ id: second.id, role: 'viewer' }])
  })
})

describe('earlier connections on the consent page (VEL-550 owner decision 2026-12-01)', () => {
  const consentSchema = z.object({ existingConnections: z.array(z.object({ id: z.string(), access: z.string(), status: z.string(), client: z.object({ clientId: z.string() }) })) })

  it('lists only this person’s live connections to this client', async () => {
    const { person, first, second } = await personInTwo('oauth-existing', ['editor', 'editor'])
    const other = await personInTwo('oauth-existing-other', ['editor', 'viewer'])
    const kept = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const revoked = await connectClient(app, person, { workspaceIds: [second.id], access: 'read' }, kept.clientId)
    await connectClient(app, other.person, { workspaceIds: [other.first.id], access: 'read' }, kept.clientId)
    await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const revokedId = await connectionOfToken(revoked.tokens.access_token)
    expect((await app.request(`/v1/oauth/connections/${revokedId ?? ''}`, as(person, { method: 'DELETE' }))).status).toBe(204)

    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(kept.clientId, newPkce()), person))
    const consent = consentSchema.parse(await (await app.request(`/v1/oauth/consent?query=${encodeURIComponent(oauthQuery)}`, as(person))).json())

    expect(consent.existingConnections.map((connection) => connection.id)).toEqual([await connectionOfToken(kept.tokens.access_token)])
    expect(consent.existingConnections[0]).toMatchObject({ access: 'read', status: 'live', client: { clientId: kept.clientId } })
  })

  it('lists none for a client the person never connected', async () => {
    const { person } = await personInTwo('oauth-existing-none', ['editor', 'viewer'])
    const clientId = await registerClient(app)
    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(clientId, newPkce()), person))

    const consent = consentSchema.parse(await (await app.request(`/v1/oauth/consent?query=${encodeURIComponent(oauthQuery)}`, as(person))).json())

    expect(consent.existingConnections).toEqual([])
  })
})

describe('logging refresh replays and reuse (VEL-550)', () => {
  const refreshAnswer = z.object({ access_token: z.string(), refresh_token: z.string() })

  it('logs a replay within the window, a reuse after it, nothing for a first use, and never a token', async () => {
    const { logger, lines } = createRecordingLogger()
    const logged = createTestApp(database.db, logger)
    const { person, first } = await personInTwo('oauth-replay-log', ['editor', 'viewer'])
    const a = await connectClient(logged, person, { workspaceIds: [first.id], access: 'read' })
    const request = { grant_type: 'refresh_token', refresh_token: a.tokens.refresh_token ?? '', client_id: a.clientId, resource: TEST_MCP_RESOURCE }
    const refreshLines = () => lines.filter((line) => line.includes('oauth.refresh_'))
    const connectionId = await connectionOfToken(a.tokens.access_token)

    const rotated = refreshAnswer.parse(await (await tokenRequest(logged, request)).json())
    expect(refreshLines()).toEqual([])

    expect((await tokenRequest(logged, request)).status).toBe(200)
    expect(refreshLines()).toHaveLength(1)
    const replay = JSON.parse(refreshLines()[0] ?? '{}') as Record<string, unknown>
    expect(replay).toMatchObject({ level: 'info', message: 'oauth.refresh_replay', client_id: a.clientId, account_id: person.accountId, connection_id: connectionId })

    await endReplayWindow(a.tokens.refresh_token ?? '')
    expect((await tokenRequest(logged, request)).status).toBe(400)
    const reuse = JSON.parse(refreshLines()[1] ?? '{}') as Record<string, unknown>
    expect(reuse).toMatchObject({ level: 'warn', message: 'oauth.refresh_reuse', client_id: a.clientId, account_id: person.accountId, connection_id: connectionId })

    const secrets = [a.tokens.access_token, a.tokens.refresh_token ?? '', rotated.access_token, rotated.refresh_token].map((token) => token.replace(/^lum(at|rt)_/u, ''))
    for (const line of lines) {
      for (const secret of secrets) {
        expect(line).not.toContain(secret)
      }
    }
  })
})

describe('earlier connections exclude ended ones (VEL-550)', () => {
  it('does not list a connection that has ended but was not revoked', async () => {
    const { person, first } = await personInTwo('oauth-existing-ended', ['editor', 'viewer'])
    const ended = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    await database.db.update(oauthAccessToken).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(oauthAccessToken.clientId, ended.clientId))
    await database.db.update(oauthRefreshToken).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(oauthRefreshToken.clientId, ended.clientId))

    const oauthQuery = consentQueryOf(await authorize(app, authorizeQuery(ended.clientId, newPkce()), person))
    const consent = z.object({ existingConnections: z.array(z.unknown()) }).parse(await (await app.request(`/v1/oauth/consent?query=${encodeURIComponent(oauthQuery)}`, as(person))).json())

    expect(consent.existingConnections).toEqual([])
  })
})

describe('more refresh logging and body caps (VEL-550)', () => {
  it('logs revoking an already-rotated refresh token as a reuse attempt, with ids only', async () => {
    const { logger, lines } = createRecordingLogger()
    const logged = createTestApp(database.db, logger)
    const { person, first } = await personInTwo('oauth-revoke-log', ['editor', 'viewer'])
    const a = await connectClient(logged, person, { workspaceIds: [first.id], access: 'read' })
    // Read before the revoke ends the connection's family and its tokens.
    const connectionId = await connectionOfToken(a.tokens.access_token)
    expect((await tokenRequest(logged, { grant_type: 'refresh_token', refresh_token: a.tokens.refresh_token ?? '', client_id: a.clientId, resource: TEST_MCP_RESOURCE })).status).toBe(200)

    await logged.request('/v1/auth/oauth2/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': testClientIp() },
      body: new URLSearchParams({ token: a.tokens.refresh_token ?? '', client_id: a.clientId, token_type_hint: 'refresh_token' }).toString(),
    })

    const reuse = lines.filter((line) => line.includes('oauth.refresh_reuse')).map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(reuse).toHaveLength(1)
    expect(reuse[0]).toMatchObject({ level: 'warn', client_id: a.clientId, account_id: person.accountId, revocation: true, connection_id: connectionId })
    expect(lines.join('\n')).not.toContain((a.tokens.refresh_token ?? '').slice('lumrt_'.length))
  })

  it('logs a refresh naming another client than the token’s, with both client ids', async () => {
    const { logger, lines } = createRecordingLogger()
    const logged = createTestApp(database.db, logger)
    const { person, first } = await personInTwo('oauth-mismatch-log', ['editor', 'viewer'])
    const a = await connectClient(logged, person, { workspaceIds: [first.id], access: 'read' })
    const otherClient = await registerClient(logged)

    const refused = await tokenRequest(logged, { grant_type: 'refresh_token', refresh_token: a.tokens.refresh_token ?? '', client_id: otherClient, resource: TEST_MCP_RESOURCE })

    expect(refused.status).toBe(400)
    const mismatch = lines.filter((line) => line.includes('oauth.refresh_reuse')).map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(mismatch).toHaveLength(1)
    expect(mismatch[0]).toMatchObject({ level: 'warn', client_mismatch: true, client_id: a.clientId, request_client_id: otherClient, account_id: person.accountId })
  })

  it('refuses a token or revocation body over 16 KiB with 413', async () => {
    for (const path of ['/v1/auth/oauth2/token', '/v1/auth/oauth2/revoke']) {
      const response = await app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': testClientIp() },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: `lumrt_${'a'.repeat(20_000)}`, token: 'x', client_id: 'x' }).toString(),
      })

      expect(response.status, path).toBe(413)
      expect(await response.json()).toMatchObject({ error: 'invalid_request' })
    }
  })

  it('refuses a refresh for another resource outside the window too, with invalid_target, and ends nothing', async () => {
    const { person, first, second } = await personInTwo('oauth-resource-outside', ['editor', 'editor'])
    const a = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })
    const b = await connectClient(app, person, { workspaceIds: [second.id], access: 'read' }, a.clientId)
    expect((await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: a.tokens.refresh_token ?? '', client_id: a.clientId, resource: TEST_MCP_RESOURCE })).status).toBe(200)
    await endReplayWindow(a.tokens.refresh_token ?? '')

    const other = await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: a.tokens.refresh_token ?? '', client_id: a.clientId, resource: 'https://elsewhere.example/api' })

    expect(other.status).toBe(400)
    expect(await other.json()).toMatchObject({ error: 'invalid_target' })
    expect(await workspacesReached(app, b.tokens.access_token)).toEqual([{ id: second.id, role: 'viewer' }])
  })
})


describe('search with an OAuth token (VEL-538)', () => {
  /** A Person in `workspace`, to own the pages written there (ADR-0031). */
  async function pageOwner(label: string, workspace: TestWorkspace) {
    const workspaceOwner = await recordCaller(database.db, `${label}-workspace-owner`)
    await addMembership(database.db, workspace.id, workspaceOwner.actor.account.id, 'owner')

    return okValue(
      await createRecordService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() }).create(workspaceOwner, workspace.slug, {
        type: 'person',
        title: `Owner ${label}`,
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail(`${label}-owner`) },
        classification: 'personal_information',
      }),
    )
  }

  async function createPage(person: SignedInPerson, workspace: TestWorkspace, ownerId: string, title: string): Promise<string> {
    const response = await app.request(
      `/v1/workspaces/${workspace.slug}/records`,
      as(person, { method: 'POST', body: { type: 'page', title, status: 'published', ownerId, body: `About ${title}`, fields: {}, classification: 'internal' } }),
    )
    expect(response.status).toBe(201)

    return z.object({ record: z.object({ id: z.string() }) }).parse(await response.json()).record.id
  }

  it('searches only the workspaces ticked on the connection, over MCP', async () => {
    const { person, first, second } = await personInTwo('oauth-search', ['editor', 'editor'])
    const firstOwner = await pageOwner('oauth-search-first', first)
    const secondOwner = await pageOwner('oauth-search-second', second)
    const word = `zqoauth${randomUUID().replace(/[^a-f]/gu, '')}`
    const ticked = await createPage(person, first, firstOwner.id, `${word} Ticked`)
    await createPage(person, second, secondOwner.id, `${word} Unticked`)
    const { tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })

    const response = await callTool(app, tokens.access_token, 'search', { query: word })
    const text = z.object({ result: z.object({ content: z.tuple([z.object({ text: z.string() })]) }) }).parse(await response.json()).result.content[0].text

    expect(text).not.toContain('Unticked')
    expect(text).not.toContain(second.id)
    expect(z.object({ results: z.array(z.object({ id: z.string() })) }).parse(JSON.parse(text)).results.map((result) => result.id)).toEqual([ticked])
  })

  it('refuses an OAuth token on /v1/search: it works on /mcp only', async () => {
    const { person, first } = await personInTwo('oauth-not-search', ['editor', 'viewer'])
    const { tokens } = await connectClient(app, person, { workspaceIds: [first.id], access: 'read' })

    expect((await app.request('/v1/search?q=anything', { headers: { authorization: `Bearer ${tokens.access_token}` } })).status).toBe(401)
    expect((await app.request('/v1/search/suggest?q=anything', { headers: { authorization: `Bearer ${tokens.access_token}` } })).status).toBe(401)
  })
})
