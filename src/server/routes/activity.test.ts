import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { createTestApp, testAuthConfig } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, testNote, testRecordService, testRecordTypes } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { addMembership, as, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson } from '../testing/workspaces.ts'

/**
 * GET /v1/workspaces/:slug/activity (VEL-551): the answer's shape, who may read
 * it, and how a bad query is refused. The service's own rules are tested in
 * `services/activity.test.ts`.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const changeSchema = z
  .object({
    recordId: z.string(),
    recordType: z.string(),
    action: z.string(),
    revision: z.number(),
    title: z.string(),
    status: z.string(),
    archived: z.boolean(),
    createdAt: z.iso.datetime(),
    actor: z.object({
      kind: z.string(),
      accountId: z.string().nullable(),
      name: z.string().nullable(),
      credential: z.unknown().nullable(),
    }),
    surface: z.string(),
    summary: z.string().nullable(),
    sources: z.array(z.string()),
    revertedFrom: z.number().nullable(),
    redactedAt: z.iso.datetime().nullable(),
  })
  .strict()

const pageSchema = z
  .object({
    changes: z.array(changeSchema),
    nextCursor: z.string().nullable(),
    hiddenCount: z.number(),
    window: z.object({ from: z.iso.datetime(), to: z.iso.datetime() }).strict(),
  })
  .strict()

interface World {
  readonly app: Hono
  readonly team: RecordTeam
  readonly viewer: SignedInPerson
  readonly outsider: SignedInPerson
}

/** A team whose workspace holds two notes by its editor, and a signed-in viewer and outsider. */
async function world(label: string): Promise<World> {
  const app = createTestApp(database.db, silentLogger, testAuthConfig, testRecordTypes)
  const team = await createRecordTeam(database.db, label)
  const viewer = await signInPerson(database.db, app, `${label}-viewer`)
  const outsider = await signInPerson(database.db, app, `${label}-outsider`)
  await addMembership(database.db, team.workspace.id, viewer.accountId, 'viewer')

  const records = testRecordService(database.db)
  okValue(await records.create(team.editor, team.workspace.slug, testNote(team, { title: 'Older note' })))
  okValue(await records.create(team.editor, team.workspace.slug, testNote(team, { title: 'Newer note' })))

  return { app, team, viewer, outsider }
}

function feedPath(slug: string, query = ''): string {
  return `/v1/workspaces/${slug}/activity${query}`
}

describe('GET /v1/workspaces/:slug/activity', () => {
  it("answers a member with the workspace's changes, newest first, in the documented shape", async () => {
    const { app, team, viewer } = await world('activity-route-shape')

    const response = await app.request(feedPath(team.workspace.slug), as(viewer))
    expect(response.status).toBe(200)

    const page = pageSchema.parse(await response.json())
    expect(page.changes.map((change) => change.title)).toEqual(['Newer note', 'Older note', team.person.title])
    expect(page.changes[0]).toMatchObject({
      recordType: 'test_note',
      revision: 1,
      surface: 'api',
      actor: { kind: 'account', accountId: team.editor.actor.account.id, credential: null },
    })
    expect(page.hiddenCount).toBe(0)
    expect(page.nextCursor).toBeNull()
    expect(Date.parse(page.window.to) - Date.parse(page.window.from)).toBe(7 * 24 * 60 * 60 * 1000)
  })

  it('pages through the changes with the cursor the last page gave', async () => {
    const { app, team, viewer } = await world('activity-route-paging')

    const first = pageSchema.parse(await (await app.request(feedPath(team.workspace.slug, '?type=test_note&limit=1'), as(viewer))).json())
    const cursor = first.nextCursor
    expect(cursor).not.toBeNull()
    const second = pageSchema.parse(await (await app.request(feedPath(team.workspace.slug, `?type=test_note&limit=1&cursor=${encodeURIComponent(cursor ?? '')}`), as(viewer))).json())

    expect(first.changes.map((change) => change.title)).toEqual(['Newer note'])
    expect(second.changes.map((change) => change.title)).toEqual(['Older note'])
    expect(second.nextCursor).toBeNull()
  })

  it('answers not found for a person who cannot reach the workspace', async () => {
    const { app, team, outsider } = await world('activity-route-scope')

    const response = await app.request(feedPath(team.workspace.slug), as(outsider))

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'not_found' })
  })

  it('refuses a request with no session', async () => {
    const { app, team } = await world('activity-route-anonymous')

    const response = await app.request(feedPath(team.workspace.slug))

    expect(response.status).toBe(401)
  })

  it('refuses a query it does not know, a repeated parameter, and a limit that is not a number', async () => {
    const { app, team, viewer } = await world('activity-route-query')
    const statusOf = async (query: string) => (await app.request(feedPath(team.workspace.slug, query), as(viewer))).status

    expect(await statusOf('?sort=oldest')).toBe(400)
    expect(await statusOf('?surface=ui&surface=api')).toBe(400)
    expect(await statusOf('?limit=ten')).toBe(400)
  })

  it('refuses a filter the service rejects, with the service\'s own reason', async () => {
    const { app, team, viewer } = await world('activity-route-refusal')

    const response = await app.request(feedPath(team.workspace.slug, '?type=not_a_type'), as(viewer))

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'unknown_type' })
  })
})
