import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { auditEntriesAbout, failAuditEntries } from '../testing/audit.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, recordCaller, testNote, testRecordService } from '../testing/records.ts'
import type { AccountRecordCaller, RecordTeam } from '../testing/records.ts'
import { redactRevision } from './revisionRedaction.ts'
import type { RedactRevisionInput, RevisionRedactionCaller } from './revisionRedaction.ts'

/**
 * Removing one revision's content (VEL-578, ADR-0021), against real Postgres,
 * through the service. The platform admin has no membership in the workspace
 * and reads nothing. Readers of the history see the placeholders, the
 * audit entry holds ids and a reason only, and a failed entry undoes the
 * removal.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const records = () => testRecordService(database.db)
const SECRET = 'Patient Jane Citizen, DOB 1980-01-02'
const AT = new Date('2026-12-05T10:00:00Z')

interface World {
  readonly team: RecordTeam
  readonly admin: AccountRecordCaller
  readonly caller: RevisionRedactionCaller
  readonly recordId: string
}

/** A record whose revision 1 holds the secret in its body, summary and sources, and whose revision 2 does not. */
async function world(label: string): Promise<World> {
  const team = await createRecordTeam(database.db, label)
  const admin = await recordCaller(database.db, `${label}-admin`, 'ui')

  await grantPlatformAdmin(database.db, admin.actor.account.id)

  const created = okValue(
    await records().create(
      team.editor,
      team.workspace.slug,
      testNote(team, { body: SECRET, summary: `Pasted ${SECRET}`, sources: [`https://example.com/${SECRET}`] }),
    ),
  )
  okValue(await records().update(team.editor, team.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'Clean' } }))

  return {
    team,
    admin,
    caller: { accountId: admin.actor.account.id, email: admin.actor.account.email, surface: 'ui' },
    recordId: created.id,
  }
}

function removal(w: World, overrides: Partial<RedactRevisionInput> = {}): RedactRevisionInput {
  return { workspaceSlug: w.team.workspace.slug, recordId: w.recordId, revision: 1, reason: 'patient_information', ...overrides }
}

function redact(w: World, input: RedactRevisionInput, caller: RevisionRedactionCaller = w.caller) {
  return redactRevision({ db: database.db, logger: silentLogger, now: () => AT }, caller, input)
}

describe('removing one revision’s content', () => {
  it('clears the revision for every reader, and leaves the record as it is now', async () => {
    const w = await world('redact-readers')

    const outcome = await redact(w, removal(w))

    expect(outcome).toEqual({ kind: 'ok', value: { revision: 1, redactedAt: AT } })

    const history = await records().getRevision(w.team.viewer, w.team.workspace.slug, w.recordId, 1)
    expect(history).toMatchObject({
      kind: 'ok',
      value: { redactedAt: AT, title: 'Removed', body: '', summary: null, sources: [], fields: {} },
    })
    expect(JSON.stringify(history)).not.toContain('Jane')

    const current = await records().get(w.team.viewer, w.team.workspace.slug, w.recordId)
    expect(current).toMatchObject({ kind: 'ok', value: { revision: 2, body: 'Clean' } })
  })

  it('writes one audit entry in the same transaction, with the record, the revision and the reason, and no content', async () => {
    const w = await world('redact-audit')

    await redact(w, removal(w))

    const entries = (await auditEntriesAbout(database.db, w.recordId)).filter((entry) => entry.action === 'record.revision_redacted')
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      action: 'record.revision_redacted',
      actorKind: 'account',
      actorAccountId: w.admin.actor.account.id,
      surface: 'ui',
      workspaceId: w.team.workspace.id,
      targetType: 'record',
      targetId: w.recordId,
      details: { revision: 1, reason: 'patient_information' },
    })
    expect(JSON.stringify(entries)).not.toContain('Jane')
  })

  it('refuses a caller who is not a platform admin, and changes nothing', async () => {
    const w = await world('redact-not-admin')

    const outcome = await redact(w, removal(w), { accountId: w.team.owner.actor.account.id, email: w.team.owner.actor.account.email, surface: 'ui' })

    expect(outcome).toEqual({ kind: 'refused', refusal: 'not_found' })
    const history = await records().getRevision(w.team.viewer, w.team.workspace.slug, w.recordId, 1)
    expect(history).toMatchObject({ kind: 'ok', value: { redactedAt: null, body: SECRET } })
  })

  it('refuses the record’s current revision, so the record cannot be left holding the content', async () => {
    const w = await world('redact-current')

    expect(await redact(w, removal(w, { revision: 2 }))).toEqual({ kind: 'refused', refusal: 'current_revision' })
  })

  it('refuses a second removal of the same revision', async () => {
    const w = await world('redact-twice')

    expect((await redact(w, removal(w))).kind).toBe('ok')
    expect(await redact(w, removal(w))).toEqual({ kind: 'refused', refusal: 'already_redacted' })
  })

  it('answers not_found for a revision the record does not have, and for a workspace that is not there', async () => {
    const w = await world('redact-missing')

    expect(await redact(w, removal(w, { revision: 9 }))).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(await redact(w, removal(w, { workspaceSlug: 'no-such-workspace-for-redaction' }))).toEqual({ kind: 'refused', refusal: 'not_found' })
  })

  it('rolls the removal back when its audit entry cannot be written', async () => {
    const w = await world('redact-rollback')
    const restore = await failAuditEntries(database.db, { action: 'record.revision_redacted', targetId: w.recordId })

    try {
      await expect(redact(w, removal(w))).rejects.toThrow()
    } finally {
      await restore()
    }

    const history = await records().getRevision(w.team.viewer, w.team.workspace.slug, w.recordId, 1)
    expect(history).toMatchObject({ kind: 'ok', value: { redactedAt: null, body: SECRET } })
  })

  it('refuses a revert to a removed revision, so a revert cannot copy the placeholders back into the record', async () => {
    const w = await world('redact-revert')
    expect((await redact(w, removal(w))).kind).toBe('ok')

    const outcome = await records().revert(w.team.editor, w.team.workspace.slug, w.recordId, { expectedRevision: 2, toRevision: 1 })

    expect(outcome).toMatchObject({ kind: 'refused', refusal: 'revision_redacted' })
    const current = await records().get(w.team.viewer, w.team.workspace.slug, w.recordId)
    expect(current).toMatchObject({ kind: 'ok', value: { revision: 2, body: 'Clean' } })
  })
})
