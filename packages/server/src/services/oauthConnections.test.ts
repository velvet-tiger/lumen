import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { Caller, OAuthGrantPrincipal } from '../actor.ts'
import { idempotencyKey, oauthClient, oauthConnection, oauthConnectionWorkspace, recordRevision } from '../db/schema/index.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordTeam, okValue, testNote, testRecordService } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { credentialOf } from '../rateLimit/rateLimitRefusal.ts'
import { createTestWorkspace } from '../testing/workspaces.ts'
import { redirectHostKey, redirectUrisShareOneHost } from '../auth/oauthProviderPlugin.ts'
import { acceptedScopeFor, clientHostOf, isCodeRedirect, requestedAccessOf } from './oauthConnections.ts'

/**
 * An MCP client acting through a person's approval (VEL-550, ADR-0019), at the
 * service layer: what a write records, and how far the grant reaches. The
 * connection rows are written directly; the flow that makes them is tested
 * over HTTP in `routes/oauth.test.ts`.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

/** A client and a live connection for the team's editor, ticking `workspaceIds`. */
async function grantFor(team: RecordTeam, workspaceIds: readonly string[], access: 'read' | 'write'): Promise<Caller & { readonly actor: { readonly kind: 'oauth_grant'; readonly grant: OAuthGrantPrincipal } }> {
  const clientId = `client-${randomUUID()}`
  const connectionId = randomUUID()
  const accountId = team.editor.actor.account.id

  await database.db.insert(oauthClient).values({ id: randomUUID(), clientId, redirectUris: ['http://127.0.0.1:1/callback'], name: 'Test client' })
  await database.db.insert(oauthConnection).values({ id: connectionId, accountId, clientId, access, createdAt: new Date(), authorizationCodeId: randomUUID() })
  await database.db.insert(oauthConnectionWorkspace).values(workspaceIds.map((workspaceId) => ({ connectionId, workspaceId })))

  return { actor: { kind: 'oauth_grant', grant: { connectionId, accountId, clientId, access } }, surface: 'mcp' }
}

const PROVENANCE = { summary: 'Add the backup policy', sources: ['https://example.com/policy'] }

describe('writes through an OAuth grant', () => {
  it('records the grant on the revision, with the connection as the credential, and keys idempotency by it', async () => {
    const team = await createRecordTeam(database.db, 'grant-write')
    const caller = await grantFor(team, [team.workspace.id], 'write')
    const key = randomUUID()

    const created = okValue(await testRecordService(database.db).createIdempotent(caller, team.workspace.slug, { ...testNote(team), ...PROVENANCE }, { idempotencyKey: key }))
    const replayed = okValue(await testRecordService(database.db).createIdempotent(caller, team.workspace.slug, { ...testNote(team), ...PROVENANCE }, { idempotencyKey: key }))

    expect(replayed).toMatchObject({ replayed: true, record: { id: created.record.id } })
    const [revision] = await database.db.select().from(recordRevision).where(eq(recordRevision.recordId, created.record.id))
    expect(revision).toMatchObject({ actorKind: 'oauth_grant', actorAccountId: team.editor.actor.account.id, actorCredentialId: caller.actor.grant.connectionId, surface: 'mcp' })
    expect(await database.db.select().from(idempotencyKey).where(eq(idempotencyKey.credentialId, caller.actor.grant.connectionId))).toHaveLength(1)
  })

  it('reaches an unticked workspace not at all', async () => {
    const team = await createRecordTeam(database.db, 'grant-unticked')
    const elsewhere = await createTestWorkspace(database.db, 'grant-elsewhere')
    const caller = await grantFor(team, [elsewhere.id], 'write')

    const outcome = await testRecordService(database.db).create(caller, team.workspace.slug, { ...testNote(team), ...PROVENANCE })

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'not_found' })
  })

  it('writes nothing once the connection is revoked', async () => {
    const team = await createRecordTeam(database.db, 'grant-revoked')
    const caller = await grantFor(team, [team.workspace.id], 'write')
    await database.db.update(oauthConnection).set({ revokedAt: new Date() }).where(eq(oauthConnection.id, caller.actor.grant.connectionId))

    const outcome = await testRecordService(database.db).create(caller, team.workspace.slug, { ...testNote(team), ...PROVENANCE })

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'not_found' })
  })

  it('acts as a viewer with read access, even for an editor', async () => {
    const team = await createRecordTeam(database.db, 'grant-read')
    const caller = await grantFor(team, [team.workspace.id], 'read')

    const outcome = await testRecordService(database.db).create(caller, team.workspace.slug, { ...testNote(team), ...PROVENANCE })

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'forbidden' })
  })
})

describe('the pure rules', () => {
  it('keys redirect hosts so loopback ports are one host and a private scheme is not a web host', () => {
    expect(redirectHostKey('http://127.0.0.1:1/cb')).toBe('loopback')
    expect(redirectHostKey('http://[::1]:2/cb')).toBe('loopback')
    expect(redirectUrisShareOneHost(['http://127.0.0.1:1/a', 'http://localhost:9/b'])).toBe(true)
    expect(redirectUrisShareOneHost(['https://claude.ai/a', 'https://claude.ai/b'])).toBe(true)
    expect(redirectUrisShareOneHost(['x-claude://claude.ai/callback', 'https://claude.ai/cb'])).toBe(false)
    expect(redirectUrisShareOneHost(['x-claude://claude.ai/callback', 'https://evil.example/cb'])).toBe(false)
  })

  it('counts a grant’s requests against its connection (VEL-549)', () => {
    const grant = { connectionId: 'conn-1', accountId: 'acc-1', clientId: 'client-1', access: 'read' } as const

    expect(credentialOf({ kind: 'oauth_grant', grant })).toEqual({ kind: 'oauth_grant', id: 'conn-1' })
  })

  it('reads the access a client asked for from its scopes', () => {
    expect(requestedAccessOf(['lumen:read', 'lumen:write'])).toBe('write')
    expect(requestedAccessOf(['lumen:read', 'offline_access'])).toBe('read')
    expect(requestedAccessOf(['offline_access'])).toBeNull()
  })

  it('accepts the scopes asked for, less write when the person chose read', () => {
    expect(acceptedScopeFor(['lumen:read', 'lumen:write', 'offline_access'], 'read')).toBe('lumen:read offline_access')
    expect(acceptedScopeFor(['lumen:read', 'lumen:write', 'offline_access'], 'write')).toBe('lumen:read lumen:write offline_access')
    expect(acceptedScopeFor(['lumen:write'], 'read')).toBeNull()
  })

  it('names the CIMD client id’s host first, else the requested redirect URI’s', () => {
    expect(clientHostOf('https://claude.ai/oauth/client.json', 'https://elsewhere.example/cb')).toBe('claude.ai (returns to elsewhere.example)')
    expect(clientHostOf('abc', 'https://other.example/cb')).toBe('other.example')
    expect(clientHostOf('abc', 'http://127.0.0.1:4000/cb')).toBe('http://127.0.0.1:4000')
    expect(clientHostOf('abc', 'com.example.app:/callback')).toBe('com.example.app:')
    // A private-use scheme keeps its scheme, so it does not pose as the web host.
    expect(clientHostOf('abc', 'x-claude://claude.ai/callback')).toBe('x-claude://claude.ai')
    expect(clientHostOf('https://claude.ai/oauth/client.json', 'x-claude://claude.ai/callback')).toBe('claude.ai (returns to x-claude://claude.ai)')
    expect(clientHostOf('https://claude.ai/oauth/client.json', 'https://claude.ai/cb')).toBe('claude.ai')
  })

  it('takes only a code redirect to the request’s own redirect URI as success', () => {
    expect(isCodeRedirect('https://app.example/cb?code=c&state=s', 'https://app.example/cb')).toBe(true)
    expect(isCodeRedirect('https://app.example/cb?error=access_denied', 'https://app.example/cb')).toBe(false)
    expect(isCodeRedirect('https://other.example/cb?code=c', 'https://app.example/cb')).toBe(false)
    expect(isCodeRedirect('http://localhost/error?error=x', 'https://app.example/cb')).toBe(false)
    // A private-use scheme has origin "null", so the host is compared on its own.
    expect(isCodeRedirect('x-claude://evil.example/callback?code=c', 'x-claude://claude.ai/callback')).toBe(false)
    expect(isCodeRedirect('x-claude://claude.ai/callback?code=c', 'x-claude://claude.ai/callback')).toBe(true)
    expect(isCodeRedirect('http://127.0.0.1:2/callback?code=c', 'http://127.0.0.1:1/callback')).toBe(false)
  })
})
