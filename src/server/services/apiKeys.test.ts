import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { ApiKeyPrincipal, Caller } from '../actor.ts'
import { workspaceApiKey } from '../db/schema/index.ts'
import { findReachableWorkspace, loadWorkspaceScope } from '../db/workspaceScope.ts'
import { createTestAuth } from '../testing/auth.ts'
import { auditEntriesAbout, failAuditEntries } from '../testing/audit.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, recordCaller } from '../testing/records.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'
import { createApiKeyService } from './apiKeys.ts'
import type { ApiKeyAuthentication, ApiKeyOutcome, ApiKeyService } from './apiKeys.ts'

/**
 * Workspace API keys (LIT-36) at the service, against real Postgres: who may
 * create, list and revoke them, what a key may reach, the first-use record,
 * and the audit entries that every change commits with.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

function keys(): ApiKeyService {
  return createApiKeyService({ db: database.db, auth: createTestAuth(database.db, silentLogger), now: () => new Date() })
}

function valueOf<Value>(outcome: ApiKeyOutcome<Value>): Value {
  if (outcome.kind === 'refused') {
    throw new Error(`Expected a key outcome, got a refusal: ${outcome.refusal}`)
  }

  return outcome.value
}

function refusalOf<Value>(outcome: ApiKeyOutcome<Value>): string {
  return outcome.kind === 'refused' ? outcome.refusal : 'accepted'
}

function principalOf(authentication: ApiKeyAuthentication): ApiKeyPrincipal {
  if (authentication.kind === 'refused') {
    throw new Error('Expected the key to authenticate, got a refusal')
  }

  return authentication.key
}

/** A key acting as itself, as the guard gives it to a route. */
function keyCaller(principal: ApiKeyPrincipal): Caller {
  return { actor: { kind: 'api_key', key: principal }, surface: 'api' }
}

describe('workspace API keys (LIT-36)', () => {
  it('lets an owner create a key, showing the secret once and storing only its hash', async () => {
    const t = await createRecordTeam(database.db, 'keys-create')

    const created = valueOf(await keys().create(t.owner, t.workspace.slug, { name: 'CI deploy', role: 'editor' }))

    expect(created.secret).toMatch(/^lum_/u)
    expect(created.key).toMatchObject({ name: 'CI deploy', role: 'editor', status: 'active', workspaceId: t.workspace.id })
    expect(created.key.display).toBe(`lum_…${created.secret.slice(-4)}`)

    const [row] = await database.db.select().from(workspaceApiKey).where(eq(workspaceApiKey.id, created.key.id))
    expect(row?.key).not.toBe(created.secret)
    expect(row?.lastFour).toBe(created.secret.slice(-4))

    const audit = await auditEntriesAbout(database.db, created.key.id)
    expect(audit.map((entry) => entry.action)).toEqual(['api_key.created'])
    expect(audit[0]?.actorKind).toBe('account')
    expect(audit[0]?.actorAccountId).toBe(t.owner.actor.account.id)
    expect(JSON.stringify(audit)).not.toContain(created.secret)
    expect(JSON.stringify(audit)).not.toContain(row?.key ?? 'no-row')
  })

  it('refuses a key to an editor, a viewer and a stranger, and refuses a key to manage keys', async () => {
    const t = await createRecordTeam(database.db, 'keys-refuse')
    const stranger = await recordCaller(database.db, 'keys-refuse-stranger')
    const owned = valueOf(await keys().create(t.owner, t.workspace.slug, { name: 'Viewer key', role: 'viewer' }))
    const principal = principalOf(await keys().authenticate(owned.secret))

    expect(refusalOf(await keys().create(t.editor, t.workspace.slug, { name: 'Nope', role: 'viewer' }))).toBe('forbidden')
    expect(refusalOf(await keys().create(t.viewer, t.workspace.slug, { name: 'Nope', role: 'viewer' }))).toBe('forbidden')
    expect(refusalOf(await keys().list(t.editor, t.workspace.slug))).toBe('forbidden')
    expect(refusalOf(await keys().create(stranger, t.workspace.slug, { name: 'Nope', role: 'viewer' }))).toBe('not_found')
    expect(refusalOf(await keys().create(keyCaller(principal), t.workspace.slug, { name: 'Nope', role: 'viewer' }))).toBe('forbidden')
    expect(refusalOf(await keys().list(keyCaller(principal), t.workspace.slug))).toBe('forbidden')
    expect(refusalOf(await keys().revoke(keyCaller(principal), t.workspace.slug, owned.key.id))).toBe('forbidden')
  })

  it('refuses a bad name or role, and names the field at fault', async () => {
    const t = await createRecordTeam(database.db, 'keys-input')

    const blank = await keys().create(t.owner, t.workspace.slug, { name: '   ', role: 'viewer' })
    const owner = await keys().create(t.owner, t.workspace.slug, { name: 'Owner key', role: 'owner' })
    const extra = await keys().create(t.owner, t.workspace.slug, { name: 'Extra', role: 'viewer', scopes: ['everything'] })

    for (const outcome of [blank, owner, extra]) {
      expect(outcome.kind === 'refused' ? outcome.refusal : 'accepted').toBe('invalid_input')
    }
    expect(blank.kind === 'refused' ? blank.issues.map((issue) => issue.path) : []).toEqual(['name'])
    expect(owner.kind === 'refused' ? owner.issues.map((issue) => issue.path) : []).toEqual(['role'])
  })

  it('lists keys newest first, revoked ones included, and never a secret or hash', async () => {
    const t = await createRecordTeam(database.db, 'keys-list')
    const first = valueOf(await keys().create(t.owner, t.workspace.slug, { name: 'First', role: 'viewer' }))
    const second = valueOf(await keys().create(t.owner, t.workspace.slug, { name: 'Second', role: 'editor' }))
    valueOf(await keys().revoke(t.owner, t.workspace.slug, first.key.id))

    const listed = valueOf(await keys().list(t.owner, t.workspace.slug))

    expect(listed.map((key) => key.name)).toEqual(['Second', 'First'])
    expect(listed.map((key) => key.status)).toEqual(['active', 'revoked'])
    expect(JSON.stringify(listed)).not.toContain(first.secret)
    expect(JSON.stringify(listed)).not.toContain(second.secret)
  })

  it('authenticates a key with its workspace and role, and records its first use once', async () => {
    const t = await createRecordTeam(database.db, 'keys-first-use')
    const created = valueOf(await keys().create(t.owner, t.workspace.slug, { name: 'Reader', role: 'viewer' }))

    const principal = principalOf(await keys().authenticate(created.secret))
    expect(principal).toEqual({ keyId: created.key.id, workspaceId: t.workspace.id, role: 'viewer' })

    await keys().authenticate(created.secret)

    const firstUses = (await auditEntriesAbout(database.db, created.key.id)).filter((entry) => entry.action === 'api_key.first_used')
    expect(firstUses).toHaveLength(1)
    expect(firstUses[0]?.actorKind).toBe('api_key')
    expect(firstUses[0]?.actorCredentialId).toBe(created.key.id)
    expect(firstUses[0]?.surface).toBe('api')

    const listed = valueOf(await keys().list(t.owner, t.workspace.slug))
    expect(listed[0]?.lastUsedAt).not.toBeNull()
    expect(listed[0]?.firstUsedAt).not.toBeNull()
  })

  it('writes one first-use entry when several first requests arrive at once', async () => {
    const t = await createRecordTeam(database.db, 'keys-race')
    const created = valueOf(await keys().create(t.owner, t.workspace.slug, { name: 'Racing', role: 'editor' }))

    const results = await Promise.all(Array.from({ length: 10 }, () => keys().authenticate(created.secret)))

    expect(results.every((result) => result.kind === 'valid')).toBe(true)
    const firstUses = (await auditEntriesAbout(database.db, created.key.id)).filter((entry) => entry.action === 'api_key.first_used')
    expect(firstUses).toHaveLength(1)
  })

  it('keeps a key working for many requests in a row, with no per-key request limit', async () => {
    const t = await createRecordTeam(database.db, 'keys-many')
    const created = valueOf(await keys().create(t.owner, t.workspace.slug, { name: 'Busy', role: 'viewer' }))

    for (let attempt = 0; attempt < 15; attempt += 1) {
      expect((await keys().authenticate(created.secret)).kind).toBe('valid')
    }
  })

  it('refuses a secret that names no key', async () => {
    expect((await keys().authenticate('lum_not_a_real_key')).kind).toBe('refused')
    expect((await keys().authenticate('not-even-a-key')).kind).toBe('refused')
  })

  it('refuses a revoked key on its next request, and records the revoke once', async () => {
    const t = await createRecordTeam(database.db, 'keys-revoke')
    const created = valueOf(await keys().create(t.owner, t.workspace.slug, { name: 'Leaving', role: 'editor' }))
    principalOf(await keys().authenticate(created.secret))

    const revoked = valueOf(await keys().revoke(t.owner, t.workspace.slug, created.key.id))
    expect(revoked.status).toBe('revoked')
    expect((await keys().authenticate(created.secret)).kind).toBe('refused')

    valueOf(await keys().revoke(t.owner, t.workspace.slug, created.key.id))
    const revokes = (await auditEntriesAbout(database.db, created.key.id)).filter((entry) => entry.action === 'api_key.revoked')
    expect(revokes).toHaveLength(1)
  })

  it('refuses an editor a revoke, and names a key that is not in the workspace as not_found', async () => {
    const t = await createRecordTeam(database.db, 'keys-revoke-refuse')
    const other = await createRecordTeam(database.db, 'keys-revoke-other')
    const created = valueOf(await keys().create(t.owner, t.workspace.slug, { name: 'Keep', role: 'viewer' }))
    const foreign = valueOf(await keys().create(other.owner, other.workspace.slug, { name: 'Elsewhere', role: 'viewer' }))

    expect(refusalOf(await keys().revoke(t.editor, t.workspace.slug, created.key.id))).toBe('forbidden')
    expect(refusalOf(await keys().revoke(t.owner, t.workspace.slug, foreign.key.id))).toBe('not_found')
  })

  it('reaches only its own workspace, with its role, and nothing once revoked', async () => {
    const t = await createRecordTeam(database.db, 'keys-scope')
    const elsewhere = await createTestWorkspace(database.db, 'keys-scope-elsewhere')
    await addMembership(database.db, elsewhere.id, t.owner.actor.account.id, 'owner')
    const created = valueOf(await keys().create(t.owner, t.workspace.slug, { name: 'Scoped', role: 'editor' }))
    const principal = principalOf(await keys().authenticate(created.secret))

    const scope = await loadWorkspaceScope(database.db, { kind: 'api_key', key: principal })

    expect(scope.workspaces.map((workspace) => [workspace.id, workspace.role])).toEqual([[t.workspace.id, 'editor']])
    expect(findReachableWorkspace(scope, elsewhere.slug)).toBeNull()

    valueOf(await keys().revoke(t.owner, t.workspace.slug, created.key.id))
    const afterRevoke = await loadWorkspaceScope(database.db, { kind: 'api_key', key: principal })
    expect(afterRevoke.workspaces).toEqual([])
  })

  it('changes nothing when the audit entry for a create cannot be written', async () => {
    const t = await createRecordTeam(database.db, 'keys-rollback')
    const restore = await failAuditEntries(database.db, { workspaceId: t.workspace.id, action: 'api_key.created' })

    try {
      await expect(keys().create(t.owner, t.workspace.slug, { name: 'Lost', role: 'viewer' })).rejects.toThrow()
    } finally {
      await restore()
    }

    const rows = await database.db.select().from(workspaceApiKey).where(eq(workspaceApiKey.workspaceId, t.workspace.id))
    expect(rows).toEqual([])
  })
})
