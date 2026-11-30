import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { ApiKeyPrincipal, Caller } from '../actor.ts'
import { apiKeyTable, workspaceMember } from '../db/schema/index.ts'
import { findReachableWorkspace, loadWorkspaceScope } from '../db/workspaceScope.ts'
import { lockActorForShare } from '../db/workspaceWrites.ts'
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
 * A person's API keys (LIT-36, ADR-0015) at the service, against real Postgres:
 * who may make, list and revoke them, what a key reaches, the first-use record,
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

describe('a person’s API keys (LIT-36, ADR-0015)', () => {
  it('lets a person make a key for themselves, shows the secret once, and stores only its hash', async () => {
    const t = await createRecordTeam(database.db, 'keys-create')

    const made = valueOf(await keys().createMine(t.editor, { name: 'CI deploy', role: 'editor' }))

    expect(made.secret).toMatch(/^lum_/u)
    expect(made.key).toMatchObject({ name: 'CI deploy', role: 'editor', status: 'active', accountId: t.editor.actor.account.id })
    expect(made.key.display).toBe(`lum_…${made.secret.slice(-4)}`)

    const [row] = await database.db.select().from(apiKeyTable).where(eq(apiKeyTable.id, made.key.id))
    expect(row?.key).not.toBe(made.secret)
    expect(row?.lastFour).toBe(made.secret.slice(-4))

    const audit = await auditEntriesAbout(database.db, made.key.id)
    expect(audit.map((entry) => entry.action)).toEqual(['api_key.created'])
    expect(audit[0]?.actorKind).toBe('account')
    expect(audit[0]?.actorAccountId).toBe(t.editor.actor.account.id)
    expect(audit[0]?.workspaceId).toBeNull()
    expect(JSON.stringify(audit)).not.toContain(made.secret)
    expect(JSON.stringify(audit)).not.toContain(row?.key ?? 'no-row')
  })

  it('refuses a person in no workspace, and refuses a key that tries to manage keys', async () => {
    const t = await createRecordTeam(database.db, 'keys-refuse')
    const stranger = await recordCaller(database.db, 'keys-refuse-stranger')
    const mine = valueOf(await keys().createMine(t.viewer, { name: 'Viewer key', role: 'viewer' }))
    const principal = principalOf(await keys().authenticate(mine.secret))

    expect(refusalOf(await keys().createMine(stranger, { name: 'Nope', role: 'viewer' }))).toBe('no_workspace')
    expect(refusalOf(await keys().createMine(keyCaller(principal), { name: 'Nope', role: 'viewer' }))).toBe('forbidden')
    expect(refusalOf(await keys().listMine(keyCaller(principal)))).toBe('forbidden')
    expect(refusalOf(await keys().revokeMine(keyCaller(principal), mine.key.id))).toBe('forbidden')
    expect(refusalOf(await keys().listForWorkspace(keyCaller(principal), t.workspace.slug))).toBe('forbidden')
    expect(refusalOf(await keys().revokeInWorkspace(keyCaller(principal), t.workspace.slug, mine.key.id))).toBe('forbidden')
  })

  it('refuses a bad name or role, and names the field at fault', async () => {
    const t = await createRecordTeam(database.db, 'keys-input')

    const blank = await keys().createMine(t.editor, { name: '   ', role: 'viewer' })
    const owner = await keys().createMine(t.editor, { name: 'Owner key', role: 'owner' })
    const extra = await keys().createMine(t.editor, { name: 'Extra', role: 'viewer', scopes: ['everything'] })

    for (const outcome of [blank, owner, extra]) {
      expect(refusalOf(outcome)).toBe('invalid_input')
    }
    expect(blank.kind === 'refused' ? blank.issues.map((issue) => issue.path) : []).toEqual(['name'])
    expect(owner.kind === 'refused' ? owner.issues.map((issue) => issue.path) : []).toEqual(['role'])
  })

  it('lists only the caller’s own keys, newest first, revoked ones included, and never a secret or hash', async () => {
    const t = await createRecordTeam(database.db, 'keys-list')
    const first = valueOf(await keys().createMine(t.editor, { name: 'First', role: 'viewer' }))
    const second = valueOf(await keys().createMine(t.editor, { name: 'Second', role: 'editor' }))
    valueOf(await keys().createMine(t.viewer, { name: 'Someone else', role: 'viewer' }))
    valueOf(await keys().revokeMine(t.editor, first.key.id))

    const listed = valueOf(await keys().listMine(t.editor))

    expect(listed.map((key) => key.name)).toEqual(['Second', 'First'])
    expect(listed.map((key) => key.status)).toEqual(['active', 'revoked'])
    expect(JSON.stringify(listed)).not.toContain(first.secret)
    expect(JSON.stringify(listed)).not.toContain(second.secret)
  })

  it('authenticates a key with its person and role, and records its first use once', async () => {
    const t = await createRecordTeam(database.db, 'keys-first-use')
    const made = valueOf(await keys().createMine(t.viewer, { name: 'Reader', role: 'viewer' }))

    const principal = principalOf(await keys().authenticate(made.secret))
    expect(principal).toEqual({ keyId: made.key.id, accountId: t.viewer.actor.account.id, role: 'viewer' })

    await keys().authenticate(made.secret)

    const firstUses = (await auditEntriesAbout(database.db, made.key.id)).filter((entry) => entry.action === 'api_key.first_used')
    expect(firstUses).toHaveLength(1)
    expect(firstUses[0]?.actorKind).toBe('api_key')
    expect(firstUses[0]?.actorCredentialId).toBe(made.key.id)
    expect(firstUses[0]?.actorAccountId).toBe(t.viewer.actor.account.id)
    expect(firstUses[0]?.surface).toBe('api')

    const listed = valueOf(await keys().listMine(t.viewer))
    expect(listed[0]?.lastUsedAt).not.toBeNull()
    expect(listed[0]?.firstUsedAt).not.toBeNull()
  })

  it('writes one first-use entry when several first requests arrive at once', async () => {
    const t = await createRecordTeam(database.db, 'keys-race')
    const made = valueOf(await keys().createMine(t.editor, { name: 'Racing', role: 'editor' }))

    const results = await Promise.all(Array.from({ length: 10 }, () => keys().authenticate(made.secret)))

    expect(results.every((result) => result.kind === 'valid')).toBe(true)
    const firstUses = (await auditEntriesAbout(database.db, made.key.id)).filter((entry) => entry.action === 'api_key.first_used')
    expect(firstUses).toHaveLength(1)
  })

  it('keeps a key working for many requests in a row, with no per-key request limit', async () => {
    const t = await createRecordTeam(database.db, 'keys-many')
    const made = valueOf(await keys().createMine(t.viewer, { name: 'Busy', role: 'viewer' }))

    for (let attempt = 0; attempt < 15; attempt += 1) {
      expect((await keys().authenticate(made.secret)).kind).toBe('valid')
    }
  })

  it('refuses a secret that names no key', async () => {
    expect((await keys().authenticate('lum_not_a_real_key')).kind).toBe('refused')
    expect((await keys().authenticate('not-even-a-key')).kind).toBe('refused')
  })

  it('reaches every workspace its person is in, at the lower of the key’s role and the person’s role', async () => {
    const t = await createRecordTeam(database.db, 'keys-reach')
    const other = await createTestWorkspace(database.db, 'keys-reach-other')
    await addMembership(database.db, other.id, t.editor.actor.account.id, 'owner')

    const viewerKey = valueOf(await keys().createMine(t.editor, { name: 'Viewer reach', role: 'viewer' }))
    const editorKey = valueOf(await keys().createMine(t.editor, { name: 'Editor reach', role: 'editor' }))

    const asViewer = await loadWorkspaceScope(database.db, keyCaller(principalOf(await keys().authenticate(viewerKey.secret))).actor)
    expect(asViewer.workspaces.map((workspace) => [workspace.id, workspace.role]).sort()).toEqual(
      [
        [t.workspace.id, 'viewer'],
        [other.id, 'viewer'],
      ].sort(),
    )

    const asEditor = await loadWorkspaceScope(database.db, keyCaller(principalOf(await keys().authenticate(editorKey.secret))).actor)
    expect(asEditor.workspaces.map((workspace) => [workspace.id, workspace.role]).sort()).toEqual(
      [
        [t.workspace.id, 'editor'],
        [other.id, 'editor'],
      ].sort(),
    )
  })

  it('stops reaching a workspace at once when its person leaves it', async () => {
    const t = await createRecordTeam(database.db, 'keys-leave')
    const made = valueOf(await keys().createMine(t.editor, { name: 'Leaving soon', role: 'editor' }))
    const principal = principalOf(await keys().authenticate(made.secret))

    await database.db
      .delete(workspaceMember)
      .where(and(eq(workspaceMember.workspaceId, t.workspace.id), eq(workspaceMember.userId, t.editor.actor.account.id)))

    const scope = await loadWorkspaceScope(database.db, { kind: 'api_key', key: principal })
    expect(findReachableWorkspace(scope, t.workspace.slug)).toBeNull()
    expect(await database.db.transaction((tx) => lockActorForShare(tx, t.workspace.id, { kind: 'api_key', key: principal }))).toBeNull()
  })

  it('refuses a revoked key on its next request, and records the revoke once', async () => {
    const t = await createRecordTeam(database.db, 'keys-revoke')
    const made = valueOf(await keys().createMine(t.editor, { name: 'Leaving', role: 'editor' }))
    principalOf(await keys().authenticate(made.secret))

    const revoked = valueOf(await keys().revokeMine(t.editor, made.key.id))
    expect(revoked.status).toBe('revoked')
    expect((await keys().authenticate(made.secret)).kind).toBe('refused')

    valueOf(await keys().revokeMine(t.editor, made.key.id))
    const revokes = (await auditEntriesAbout(database.db, made.key.id)).filter((entry) => entry.action === 'api_key.revoked')
    expect(revokes).toHaveLength(1)
  })

  it('refuses a person a revoke of another person’s key, as not_found', async () => {
    const t = await createRecordTeam(database.db, 'keys-revoke-other')
    const made = valueOf(await keys().createMine(t.editor, { name: 'Not yours', role: 'viewer' }))

    expect(refusalOf(await keys().revokeMine(t.viewer, made.key.id))).toBe('not_found')
    expect((await keys().authenticate(made.secret)).kind).toBe('valid')
  })

  it('lets an owner revoke a member’s key in the owner’s workspace, and nobody else', async () => {
    const t = await createRecordTeam(database.db, 'keys-owner-revoke')
    const outsider = await recordCaller(database.db, 'keys-owner-revoke-outsider')
    const elsewhere = await createTestWorkspace(database.db, 'keys-owner-revoke-elsewhere')
    await addMembership(database.db, elsewhere.id, outsider.actor.account.id, 'owner')
    const member = valueOf(await keys().createMine(t.editor, { name: 'Member key', role: 'editor' }))
    const stranger = valueOf(await keys().createMine(outsider, { name: 'Stranger key', role: 'viewer' }))

    expect(refusalOf(await keys().revokeInWorkspace(t.editor, t.workspace.slug, member.key.id))).toBe('forbidden')
    expect(refusalOf(await keys().revokeInWorkspace(t.owner, t.workspace.slug, stranger.key.id))).toBe('not_found')

    const revoked = valueOf(await keys().revokeInWorkspace(t.owner, t.workspace.slug, member.key.id))
    expect(revoked.status).toBe('revoked')
    expect((await keys().authenticate(member.secret)).kind).toBe('refused')

    const revokes = (await auditEntriesAbout(database.db, member.key.id)).filter((entry) => entry.action === 'api_key.revoked')
    expect(revokes.map((entry) => entry.workspaceId)).toEqual([t.workspace.id])
    expect(revokes[0]?.actorAccountId).toBe(t.owner.actor.account.id)
  })

  it('lets an owner list the keys of the workspace’s members, and refuses an editor', async () => {
    const t = await createRecordTeam(database.db, 'keys-owner-list')
    const memberKey = valueOf(await keys().createMine(t.editor, { name: 'Member list key', role: 'editor' }))

    const listed = valueOf(await keys().listForWorkspace(t.owner, t.workspace.slug))
    expect(listed.map((key) => key.id)).toContain(memberKey.key.id)
    expect(listed.find((key) => key.id === memberKey.key.id)?.personName).toBe(t.editor.actor.account.name)
    expect(JSON.stringify(listed)).not.toContain(memberKey.secret)

    expect(refusalOf(await keys().listForWorkspace(t.editor, t.workspace.slug))).toBe('forbidden')
  })

  it('changes nothing when the audit entry for a create cannot be written', async () => {
    const t = await createRecordTeam(database.db, 'keys-rollback')
    const restore = await failAuditEntries(database.db, { action: 'api_key.created' })

    try {
      await expect(keys().createMine(t.editor, { name: 'Lost', role: 'viewer' })).rejects.toThrow()
    } finally {
      await restore()
    }

    const rows = await database.db.select().from(apiKeyTable).where(eq(apiKeyTable.accountId, t.editor.actor.account.id))
    expect(rows).toEqual([])
  })
})
