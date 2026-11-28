import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { createTestApp, uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { addMembership, as, createTestWorkspace, signInPerson } from '../testing/workspaces.ts'

/**
 * Who may read the audit log through `GET /v1/audit`, and that nothing in
 * the API can change it.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const pageSchema = z.object({
  entries: z.array(
    z.object({
      id: z.string(),
      action: z.string(),
      workspace: z.object({ id: z.string(), slug: z.string().nullable() }).nullable(),
      actor: z.object({ accountId: z.string().nullable() }),
      clientReportedIp: z.string().nullable(),
    }),
  ),
  nextCursor: z.string().nullable(),
})

/** Two workspaces, each with an owner, one with an editor and a viewer, an outsider and a platform admin. */
async function world(label: string) {
  const app = createTestApp(database.db, silentLogger)
  const owner = await signInPerson(database.db, app, `${label}-owner`)
  const editor = await signInPerson(database.db, app, `${label}-editor`)
  const viewer = await signInPerson(database.db, app, `${label}-viewer`)
  const otherOwner = await signInPerson(database.db, app, `${label}-other-owner`)
  const outsider = await signInPerson(database.db, app, `${label}-outsider`)
  const admin = await signInPerson(database.db, app, `${label}-admin`)
  const workspace = await createTestWorkspace(database.db, `${label}-a`)
  const other = await createTestWorkspace(database.db, `${label}-b`)
  await addMembership(database.db, workspace.id, owner.accountId, 'owner')
  await addMembership(database.db, workspace.id, editor.accountId, 'editor')
  await addMembership(database.db, workspace.id, viewer.accountId, 'viewer')
  await addMembership(database.db, other.id, otherOwner.accountId, 'owner')
  await grantPlatformAdmin(database.db, admin.accountId)

  // One recorded change in each workspace.
  for (const [inviter, slug] of [
    [owner, workspace.slug],
    [otherOwner, other.slug],
  ] as const) {
    const response = await app.request(
      `/v1/workspaces/${slug}/invitations`,
      as(inviter, { method: 'POST', body: { email: uniqueEmail(`${label}-invitee`), role: 'viewer' } }),
    )
    expect(response.status).toBe(201)
  }

  return { app, workspace, other, owner, editor, viewer, otherOwner, outsider, admin }
}

describe('GET /v1/audit', () => {
  it('answers 401 without a session', async () => {
    const w = await world('audit-signed-out')

    expect((await w.app.request('/v1/audit')).status).toBe(401)
  })

  it('shows a platform admin every entry, platform-level ones included', async () => {
    const w = await world('audit-admin')

    const response = await w.app.request(`/v1/audit?limit=100`, as(w.admin))

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const page = pageSchema.parse(await response.json())
    const workspaces = new Set(page.entries.map((entry) => entry.workspace?.id ?? null))
    expect(workspaces).toContain(null)
    expect(workspaces).toContain(w.workspace.id)
    expect(workspaces).toContain(w.other.id)
  })

  it('narrows a platform admin to one workspace on request', async () => {
    const w = await world('audit-admin-filter')

    const page = pageSchema.parse(await (await w.app.request(`/v1/audit?workspace=${w.other.slug}`, as(w.admin))).json())

    expect(page.entries.length).toBeGreaterThan(0)
    expect(page.entries.every((entry) => entry.workspace?.id === w.other.id)).toBe(true)
  })

  it("shows a workspace owner their workspace's entries only", async () => {
    const w = await world('audit-owner')

    for (const path of ['/v1/audit?limit=100', `/v1/audit?workspace=${w.workspace.slug}`]) {
      const response = await w.app.request(path, as(w.owner))

      expect(response.status, path).toBe(200)
      const page = pageSchema.parse(await response.json())
      expect(page.entries.length, path).toBeGreaterThan(0)
      expect(
        page.entries.every((entry) => entry.workspace?.id === w.workspace.id),
        path,
      ).toBe(true)
    }
  })

  it("answers 404 to an owner asking for a workspace they do not own, and to everyone who owns none", async () => {
    const w = await world('audit-refused')
    const refusals = [
      { person: w.owner, path: `/v1/audit?workspace=${w.other.slug}` },
      { person: w.owner, path: '/v1/audit?workspace=no-such-workspace' },
      { person: w.admin, path: '/v1/audit?workspace=no-such-workspace' },
      ...[w.editor, w.viewer, w.outsider].flatMap((person) => [
        { person, path: '/v1/audit' },
        { person, path: `/v1/audit?workspace=${w.workspace.slug}` },
      ]),
    ]

    for (const { person, path } of refusals) {
      const response = await w.app.request(path, as(person))

      expect(response.status, `${person.email} ${path}`).toBe(404)
      expect(await response.json()).toEqual({ error: 'not_found' })
    }
  })

  it('pages through every entry, newest first, with no entry twice', async () => {
    const w = await world('audit-pages')

    for (let index = 0; index < 4; index += 1) {
      const response = await w.app.request(
        `/v1/workspaces/${w.workspace.slug}/invitations`,
        as(w.owner, { method: 'POST', body: { email: uniqueEmail('audit-pages-more'), role: 'viewer' } }),
      )
      expect(response.status).toBe(201)
    }

    const all = pageSchema.parse(await (await w.app.request(`/v1/audit?workspace=${w.workspace.slug}&limit=100`, as(w.admin))).json())
    expect(all.entries).toHaveLength(5)
    const seen: string[] = []
    let cursor: string | null = null

    do {
      const query: string = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`
      const response: Response = await w.app.request(`/v1/audit?workspace=${w.workspace.slug}&limit=2${query}`, as(w.admin))
      const page = pageSchema.parse(await response.json())

      expect(page.entries.length).toBeLessThanOrEqual(2)
      seen.push(...page.entries.map((entry) => entry.id))
      cursor = page.nextCursor
    } while (cursor !== null)

    expect(seen).toEqual(all.entries.map((entry) => entry.id))
  })

  it('answers 400 to a malformed query', async () => {
    const w = await world('audit-bad-query')

    for (const query of ['limit=0', 'limit=101', 'limit=ten', 'cursor=not-a-cursor', 'workspace=Not_A_Slug', 'sort=oldest']) {
      expect((await w.app.request(`/v1/audit?${query}`, as(w.admin))).status, query).toBe(400)
    }
  })

  it('answers 400 invalid_cursor to a cursor naming a date that does not exist', async () => {
    const w = await world('audit-impossible-cursor')

    // Month 99 exists nowhere. Year 0000 exists for JavaScript (1 BC) but not for Postgres.
    for (const time of ['2024-99-99T99:99:99.000000Z', '0000-01-01T00:00:00.000000Z']) {
      const cursor = Buffer.from(JSON.stringify({ t: time, id: 'x' })).toString('base64url')
      const response = await w.app.request(`/v1/audit?cursor=${cursor}`, as(w.admin))

      expect(response.status, time).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid_cursor' })
    }

    // The earliest and latest years the cursor's form allows both work.
    for (const time of ['0001-01-01T00:00:00.000000Z', '9999-12-31T23:59:59.999999Z']) {
      const cursor = Buffer.from(JSON.stringify({ t: time, id: 'x' })).toString('base64url')

      expect((await w.app.request(`/v1/audit?cursor=${cursor}`, as(w.admin))).status, time).toBe(200)
    }
  })

  it("names the stored IP as the client's own claim", async () => {
    const w = await world('audit-ip')

    const response = await w.app.request(`/v1/audit?limit=100`, as(w.admin))
    const body: unknown = await response.json()

    expect(JSON.stringify(body)).not.toContain('"ipAddress"')
    expect(pageSchema.parse(body).entries.some((entry) => entry.clientReportedIp !== null)).toBe(true)
  })

  it('has no way to change or delete an entry', async () => {
    const w = await world('audit-read-only')

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect((await w.app.request('/v1/audit', as(w.admin, { method }))).status, method).toBe(404)
    }
  })
})
