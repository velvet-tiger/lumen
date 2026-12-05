import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { auditEntriesAbout } from '../testing/audit.ts'
import { createTestApp } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, testNote, testRecordService } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { addMembership, as, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson } from '../testing/workspaces.ts'

/**
 * `POST /v1/admin/workspaces/:slug/records/:id/revisions/:n/redact` (VEL-578,
 * ADR-0021), through the real routes and services. A member reads the
 * history afterwards, and sees the placeholders, never the content.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const SECRET = 'Patient Jane Citizen, DOB 1980-01-02'

interface World {
  readonly app: Hono
  readonly admin: SignedInPerson
  /** A member of the workspace, who may read its history but not remove content. */
  readonly viewer: SignedInPerson
  readonly team: RecordTeam
  readonly recordId: string
}

async function world(label: string): Promise<World> {
  const app = createTestApp(database.db, silentLogger)
  const admin = await signInPerson(database.db, app, `${label}-admin`)
  const viewer = await signInPerson(database.db, app, `${label}-viewer`)
  await grantPlatformAdmin(database.db, admin.accountId)

  const team = await createRecordTeam(database.db, label)
  await addMembership(database.db, team.workspace.id, viewer.accountId, 'viewer')

  const records = testRecordService(database.db)
  const created = okValue(await records.create(team.editor, team.workspace.slug, testNote(team, { body: SECRET })))
  okValue(await records.update(team.editor, team.workspace.slug, created.id, { expectedRevision: 1, changes: { body: 'Clean' } }))

  return { app, admin, viewer, team, recordId: created.id }
}

function redactPath(w: World, revision: string | number, recordId: string = w.recordId): string {
  return `/v1/admin/workspaces/${w.team.workspace.slug}/records/${recordId}/revisions/${revision}/redact`
}

function historyPath(w: World, revision: number): string {
  return `/v1/workspaces/${w.team.workspace.slug}/records/${w.recordId}/revisions/${revision}`
}

describe('removing a revision’s content over the admin route', () => {
  it('removes it for an admin, answers with the time, and a member then sees only the placeholders', async () => {
    const w = await world('route-redact')

    const response = await w.app.request(redactPath(w, 1), as(w.admin, { method: 'POST', body: { reason: 'patient_information' } }))

    expect(response.status).toBe(200)
    const answer = (await response.json()) as { revision: number; redactedAt: string }
    expect(answer.revision).toBe(1)
    expect(Number.isNaN(Date.parse(answer.redactedAt))).toBe(false)

    const history = await w.app.request(historyPath(w, 1), as(w.viewer))
    expect(history.status).toBe(200)
    const text = await history.text()
    expect(text).not.toContain('Jane')
    expect(JSON.parse(text)).toMatchObject({ revision: { redactedAt: answer.redactedAt, body: '', title: 'Removed', summary: null, sources: [] } })
  })

  it('writes one audit entry with the record, the revision and the reason, and no content', async () => {
    const w = await world('route-audit')

    await w.app.request(redactPath(w, 1), as(w.admin, { method: 'POST', body: { reason: 'secret' } }))

    const entries = (await auditEntriesAbout(database.db, w.recordId)).filter((entry) => entry.action === 'record.revision_redacted')
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ surface: 'ui', details: { revision: 1, reason: 'secret' } })
    expect(JSON.stringify(entries)).not.toContain('Jane')
  })

  it('answers 409 for the current revision, and for a revision removed before', async () => {
    const w = await world('route-conflict')

    expect((await w.app.request(redactPath(w, 2), as(w.admin, { method: 'POST', body: { reason: 'other' } }))).status).toBe(409)

    const first = await w.app.request(redactPath(w, 1), as(w.admin, { method: 'POST', body: { reason: 'other' } }))
    expect(first.status).toBe(200)

    const second = await w.app.request(redactPath(w, 1), as(w.admin, { method: 'POST', body: { reason: 'other' } }))
    expect(second.status).toBe(409)
    expect(await second.json()).toEqual({ error: 'already_redacted' })
  })

  it('answers 404 for a revision the record does not have, a number that is not one, or an unknown record', async () => {
    const w = await world('route-missing')

    for (const [revision, recordId] of [
      [9, w.recordId],
      ['0', w.recordId],
      ['abc', w.recordId],
      [1, 'no-such-record'],
    ] as const) {
      const response = await w.app.request(redactPath(w, revision, recordId), as(w.admin, { method: 'POST', body: { reason: 'other' } }))

      expect(response.status, `${revision} of ${recordId}`).toBe(404)
      expect(await response.json()).toEqual({ error: 'not_found' })
    }
  })

  it('answers 400 to a reason outside the list, or to a body with more than the reason', async () => {
    const w = await world('route-body')

    for (const body of [{ reason: 'Jane Citizen' }, { reason: 'secret', note: 'extra' }, {}]) {
      const response = await w.app.request(redactPath(w, 1), as(w.admin, { method: 'POST', body }))

      expect(response.status, JSON.stringify(body)).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid_request' })
    }
  })

  it('answers 404 to a member who is not a platform admin, and removes nothing', async () => {
    const w = await world('route-member')

    const response = await w.app.request(redactPath(w, 1), as(w.viewer, { method: 'POST', body: { reason: 'secret' } }))

    expect(response.status).toBe(404)
    const history = await w.app.request(historyPath(w, 1), as(w.viewer))
    expect(await history.json()).toMatchObject({ revision: { redactedAt: null, body: SECRET } })
  })

  it('refuses a change from another origin, as the other admin changes do', async () => {
    const w = await world('route-origin')

    const response = await w.app.request(redactPath(w, 1), {
      method: 'POST',
      headers: { cookie: w.admin.cookie, origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'secret' }),
    })

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'forbidden_origin' })
  })
})
