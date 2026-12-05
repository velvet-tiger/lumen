import { randomUUID } from 'node:crypto'

import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { createTestApp, testAuthConfig, uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { addMembership, as, createTestWorkspace, ensureDirectoryWorkspace, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson, TestWorkspace } from '../testing/workspaces.ts'

/**
 * The handbook routes, and Pages through the record routes, with the
 * production registry and real sign-in (VEL-533). Includes the draft checks
 * on every HTTP answer a viewer gets (ADR-0011).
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

const DRAFT_TITLE = 'Draft route plan'

const createdSchema = z.object({ record: z.object({ id: z.string(), revision: z.number() }) })
const pageSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    slug: z.string(),
    status: z.string(),
    kind: z.string().nullable(),
    parentId: z.string().nullable(),
    detached: z.boolean(),
    archived: z.boolean(),
    revision: z.number(),
    tags: z.array(z.object({ id: z.string(), name: z.string(), archived: z.boolean() })),
  })
  .strict()
const treeSchema = z.object({ pages: z.array(pageSchema), truncated: z.boolean() }).strict()

interface World {
  readonly app: Hono
  readonly workspace: TestWorkspace
  readonly editor: SignedInPerson
  readonly viewer: SignedInPerson
  readonly personId: string
  readonly draft: string
  readonly child: string
  readonly other: string
}

function handbookPath(slug: string, suffix = ''): string {
  return `/v1/workspaces/${slug}/handbook${suffix}`
}

async function createRecord(app: Hono, person: SignedInPerson, slug: string, body: Record<string, unknown>): Promise<string> {
  const response = await app.request(`/v1/workspaces/${slug}/records`, as(person, { method: 'POST', body }))

  expect(response.status, await response.clone().text()).toBe(201)
  return createdSchema.parse(await response.json()).record.id
}

function page(personId: string, title: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { type: 'page', title, status: 'published', ownerId: personId, body: `# ${title}`, fields: {}, classification: 'internal', ...overrides }
}

async function world(label: string): Promise<World> {
  const app = createTestApp(database.db, silentLogger, testAuthConfig)
  // One at a time: each sign-in stubs Google's token endpoint with its own claims.
  const editor = await signInPerson(database.db, app, `${label}-editor`)
  const viewer = await signInPerson(database.db, app, `${label}-viewer`)
  const directoryOwner = await signInPerson(database.db, app, `${label}-directory-owner`)
  const workspace = await createTestWorkspace(database.db, `${label}-ws`)
  const directory = await ensureDirectoryWorkspace(database.db)
  await addMembership(database.db, workspace.id, editor.accountId, 'owner')
  await addMembership(database.db, workspace.id, viewer.accountId, 'viewer')
  await addMembership(database.db, directory.id, directoryOwner.accountId, 'owner')
  const personId = await createRecord(app, directoryOwner, directory.slug, {
    type: 'person',
    title: `Owner ${label}`,
    slug: `owner-${randomUUID()}`,
    status: 'active',
    body: '',
    fields: { email: uniqueEmail(`${label}-person`) },
    classification: 'personal_information',
  })
  const draft = await createRecord(app, editor, workspace.slug, page(personId, DRAFT_TITLE, { status: 'draft' }))
  const child = await createRecord(app, editor, workspace.slug, page(personId, 'Child', { parentId: draft }))
  const other = await createRecord(app, editor, workspace.slug, page(personId, 'Other'))

  return { app, workspace, editor, viewer, personId, draft, child, other }
}

async function readTree(w: World, person: SignedInPerson, query = ''): Promise<z.infer<typeof treeSchema>> {
  const response = await w.app.request(handbookPath(w.workspace.slug, query), as(person))

  expect(response.status, await response.clone().text()).toBe(200)
  return treeSchema.parse(await response.json())
}

async function revisionOf(w: World, id: string): Promise<number> {
  const tree = await readTree(w, w.editor)
  const found = tree.pages.find((p) => p.id === id)

  if (found === undefined) {
    throw new Error(`Page ${id} is not in the tree`)
  }

  return found.revision
}

function moveRequest(person: SignedInPerson, body: unknown, revision: number | null): RequestInit {
  return as(person, { method: 'POST', body, headers: revision === null ? {} : { 'if-match': `"${revision}"` } })
}

describe('handbook routes without a session', () => {
  it('answer 401', async () => {
    const w = await world('hb-route-signed-out')

    for (const [path, method] of [
      [handbookPath(w.workspace.slug), 'GET'],
      [handbookPath(w.workspace.slug, `/${w.other}/move`), 'POST'],
    ] as const) {
      const response = await w.app.request(path, { method })

      expect(response.status, `${method} ${path}`).toBe(401)
    }
  })
})

describe('GET /v1/workspaces/:slug/handbook', () => {
  it('gives an editor the tree, drafts included, and refuses a parameter it does not know or one given twice', async () => {
    const w = await world('hb-route-tree')
    const tree = await readTree(w, w.editor)

    expect(tree.pages.map((p) => [p.title, p.parentId])).toEqual([
      [DRAFT_TITLE, null],
      ['Child', w.draft],
      ['Other', null],
    ])
    expect((await w.app.request(handbookPath(w.workspace.slug, '?sort=title'), as(w.editor))).status).toBe(400)
    expect((await w.app.request(handbookPath(w.workspace.slug, '?tag=a&tag=b'), as(w.editor))).status).toBe(400)
    expect((await w.app.request(handbookPath('no-such-workspace'), as(w.editor))).status).toBe(404)
  })

  it('never shows a viewer the draft, through the tree, the record routes, the list, the links or the link picker’s suggestions', async () => {
    const w = await world('hb-route-drafts')
    const answers = [
      await w.app.request(handbookPath(w.workspace.slug), as(w.viewer)),
      await w.app.request(handbookPath(w.workspace.slug, '?archived=true'), as(w.viewer)),
      await w.app.request(`/v1/workspaces/${w.workspace.slug}/records?type=page`, as(w.viewer)),
      await w.app.request(`/v1/workspaces/${w.workspace.slug}/records?type=page&status=draft`, as(w.viewer)),
      await w.app.request(`/v1/workspaces/${w.workspace.slug}/records/${w.child}/links`, as(w.viewer)),
      await w.app.request('/v1/search/suggest?q=draft&type=page', as(w.viewer)),
    ]

    for (const response of answers) {
      const text = await response.text()

      expect(response.status, text).toBe(200)
      expect(text).not.toContain(DRAFT_TITLE)
      expect(text).not.toContain(w.draft)
    }

    // The suggestion check above means something only if an editor is offered the draft.
    expect(await (await w.app.request('/v1/search/suggest?q=draft&type=page', as(w.editor))).text()).toContain(w.draft)
    expect((await w.app.request(`/v1/workspaces/${w.workspace.slug}/records/${w.draft}`, as(w.viewer))).status).toBe(404)
    const tree = await readTree(w, w.viewer)
    expect(tree.pages.find((p) => p.id === w.child)).toMatchObject({ parentId: null, detached: false })
  })
})

describe('pages through the record routes', () => {
  it('refuse a parent on an update, an empty body, and a parent that is not a page', async () => {
    const w = await world('hb-route-records')
    const patch = await w.app.request(
      `/v1/workspaces/${w.workspace.slug}/records/${w.other}`,
      as(w.editor, { method: 'PATCH', body: { parentId: null }, headers: { 'if-match': '"1"' } }),
    )

    expect(patch.status).toBe(400)
    const empty = await w.app.request(`/v1/workspaces/${w.workspace.slug}/records`, as(w.editor, { method: 'POST', body: page(w.personId, 'Empty', { body: '' }) }))
    expect(empty.status).toBe(422)
    expect(await empty.json()).toMatchObject({ error: 'body_required' })
    const orphan = await w.app.request(
      `/v1/workspaces/${w.workspace.slug}/records`,
      as(w.editor, { method: 'POST', body: page(w.personId, 'Orphan', { parentId: w.personId }) }),
    )
    expect(orphan.status).toBe(422)
    expect(await orphan.json()).toEqual({ error: 'invalid_parent' })
  })
})

describe('POST /v1/workspaces/:slug/handbook/:id/move', () => {
  it('moves a page with If-Match and answers with the page and its new revision', async () => {
    const w = await world('hb-route-move')
    const revision = await revisionOf(w, w.other)
    const response = await w.app.request(handbookPath(w.workspace.slug, `/${w.other}/move`), moveRequest(w.editor, { parentId: w.draft }, revision))

    expect(response.status, await response.clone().text()).toBe(200)
    expect(response.headers.get('etag')).toBe(`"${revision + 1}"`)
    const moved = z.object({ page: pageSchema }).parse(await response.json()).page
    expect(moved).toMatchObject({ id: w.other, parentId: w.draft, revision: revision + 1 })
  })

  it('keeps the summary and sources of a move in the revision it makes', async () => {
    const w = await world('hb-route-move-provenance')
    const revision = await revisionOf(w, w.other)
    const body = { parentId: null, summary: 'Moves it to the top', sources: ['VEL-527'] }
    const response = await w.app.request(handbookPath(w.workspace.slug, `/${w.other}/move`), moveRequest(w.editor, body, revision))

    expect(response.status, await response.clone().text()).toBe(200)
    const revisions = z
      .object({ revisions: z.array(z.object({ revision: z.number(), summary: z.string().nullable(), sources: z.array(z.string()) })) })
      .parse(await (await w.app.request(`/v1/workspaces/${w.workspace.slug}/records/${w.other}/revisions`, as(w.editor))).json()).revisions
    expect(revisions[0]).toEqual({ revision: revision + 1, summary: 'Moves it to the top', sources: ['VEL-527'] })
  })

  it('answers 428 without If-Match, 409 stale with the page, 403 to a viewer and 422 for a loop', async () => {
    const w = await world('hb-route-move-refusals')
    const path = (id: string) => handbookPath(w.workspace.slug, `/${id}/move`)
    const revision = await revisionOf(w, w.draft)

    expect((await w.app.request(path(w.draft), moveRequest(w.editor, { parentId: null }, null))).status).toBe(428)

    const stale = await w.app.request(path(w.draft), moveRequest(w.editor, { parentId: null }, revision + 3))
    expect(stale.status).toBe(409)
    expect(z.object({ error: z.literal('stale'), page: pageSchema }).parse(await stale.json()).page.revision).toBe(revision)

    expect((await w.app.request(path(w.other), moveRequest(w.viewer, { parentId: null }, 1))).status).toBe(403)

    const loop = await w.app.request(path(w.draft), moveRequest(w.editor, { parentId: w.child }, revision))
    expect(loop.status).toBe(422)
    expect(await loop.json()).toEqual({ error: 'page_cycle' })

    expect((await w.app.request(path(w.draft), moveRequest(w.editor, { parentId: null, extra: true }, revision))).status).toBe(400)
    expect((await w.app.request(path(w.draft), moveRequest(w.editor, { parentId: null, beforeId: w.child }, revision))).status).toBe(400)
  })
})
