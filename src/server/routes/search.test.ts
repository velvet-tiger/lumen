import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { createTestApp, testApiKeyService, testAuthConfig, testRateLimits } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../testing/logger.ts'
import type { AccountRecordCaller } from '../testing/records.ts'
import { createIn, ownerIn, pageInput, searchRecords, searchWorld, uniqueWord, vendorInput } from '../testing/search.ts'
import type { SearchWorld } from '../testing/search.ts'
import { addMembership, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson } from '../testing/workspaces.ts'

/**
 * `GET /v1/search` and `GET /v1/search/suggest` over HTTP against real
 * Postgres (VEL-538): with a session and with an API key, what never leaks,
 * the answer's shape, and the refusals.
 */

let database: TestDatabase
let app: Hono

beforeAll(async () => {
  database = await connectTestDatabase()
  app = createTestApp(database.db, silentLogger)
})

afterAll(async () => {
  await database.close()
})

const resultSchema = z
  .object({
    id: z.string(),
    workspace: z.object({ id: z.string(), slug: z.string(), name: z.string() }).strict(),
    type: z.string(),
    title: z.string(),
    status: z.string(),
    archived: z.boolean(),
    owner: z.object({ id: z.string(), name: z.string().nullable() }).strict().nullable(),
    tags: z.array(z.string()),
    updatedAt: z.iso.datetime(),
    snippet: z.array(z.object({ text: z.string(), match: z.boolean() }).strict()),
  })
  .strict()

const pageSchema = z.object({ results: z.array(resultSchema), nextCursor: z.string().nullable() }).strict()

const suggestionsSchema = z.object({
  suggestions: z.array(
    z.object({ id: z.string(), workspace: z.object({ id: z.string(), slug: z.string(), name: z.string() }), type: z.string(), title: z.string(), status: z.string(), archived: z.boolean() }).strict(),
  ),
})

/** A world, a signed-in person who is editor in `home` and viewer in `second`, and an API key of `w.person`. */
interface RouteWorld {
  readonly w: SearchWorld
  readonly session: SignedInPerson
  readonly key: string
}

async function keyOf(person: AccountRecordCaller): Promise<string> {
  const created = await testApiKeyService(database.db).createMine(person, { name: 'Search key', role: 'viewer' })

  if (created.kind === 'refused') {
    throw new Error(`Could not create the key: ${created.refusal}`)
  }

  return created.value.secret
}

async function routeWorld(label: string): Promise<RouteWorld> {
  const w = await searchWorld(database.db, label)
  const session = await signInPerson(database.db, app, `${label}-session`)
  await addMembership(database.db, w.home.id, session.accountId, 'editor')
  await addMembership(database.db, w.second.id, session.accountId, 'viewer')

  return { w, session, key: await keyOf(w.person) }
}

function withSession(session: SignedInPerson): RequestInit {
  return { headers: { cookie: session.cookie, origin: testAuthConfig.url } }
}

function withKey(key: string): RequestInit {
  return { headers: { authorization: `Bearer ${key}` } }
}

function searchUrl(parameters: Readonly<Record<string, string>>, path = '/v1/search'): string {
  return `${path}?${new URLSearchParams(parameters).toString()}`
}

describe('GET /v1/search (VEL-538)', () => {
  it('finds records for a session and for an API key, uncached, and never one in a workspace the caller cannot reach', async () => {
    const { w, session, key } = await routeWorld('search-route-leak')
    const word = uniqueWord()
    const visible = await createIn(database.db, w.homeOwner, w.home, pageInput(w, `${word} Visible`, { body: `About ${word} and more.` }))
    await createIn(database.db, w.elsewhereOwner, w.elsewhere, vendorInput(w, `${word} Secret`, { ownerId: ownerIn(w, w.elsewhere).id, body: `${word} secret body` }))

    for (const init of [withSession(session), withKey(key)]) {
      const response = await app.request(searchUrl({ q: word }), init)
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const text = await response.text()
      expect(text).not.toContain('Secret')
      expect(text).not.toContain('secret')
      expect(text).not.toContain(w.elsewhere.id)
      expect(text).not.toMatch(/<mark|\\u0001|\\u0002/u)

      const page = pageSchema.parse(JSON.parse(text))
      expect(page.results.map((result) => result.id)).toEqual([visible.id])
      expect(page.results[0]?.snippet.some((segment) => segment.match && segment.text.toLowerCase() === word)).toBe(true)
      expect(page.results[0]?.owner).toEqual({ id: w.owner.id, name: w.owner.title })

      const suggested = await app.request(searchUrl({ q: word.slice(0, 6) }, '/v1/search/suggest'), init)
      expect(suggested.status).toBe(200)
      const suggestionsText = await suggested.text()
      expect(suggestionsText).not.toContain('Secret')
      expect(suggestionsSchema.parse(JSON.parse(suggestionsText)).suggestions.map((suggestion) => suggestion.id)).toEqual([visible.id])

      const unreachable = await app.request(searchUrl({ q: word, workspace: w.elsewhere.slug }), init)
      expect(unreachable.status).toBe(404)
      expect(await unreachable.json()).toEqual({ error: 'not_found' })
      const missing = await app.request(searchUrl({ q: word, workspace: 'no-such-workspace' }), init)
      expect(await missing.json()).toEqual({ error: 'not_found' })
    }
  })

  it('takes every filter from the query string, and pages with a cursor', async () => {
    const { w, key } = await routeWorld('search-route-filters')
    const word = uniqueWord()

    for (let index = 0; index < 3; index += 1) {
      await createIn(database.db, w.homeOwner, w.home, vendorInput(w, `${word} Vendor ${index}`))
    }

    const archived = await createIn(database.db, w.homeOwner, w.home, pageInput(w, `${word} Archived`))
    const archiving = await searchRecords(database.db).archive(w.homeOwner, w.home.slug, archived.id, { expectedRevision: archived.revision })
    expect(archiving.kind).toBe('ok')

    const first = pageSchema.parse(await (await app.request(searchUrl({ q: word, workspace: w.home.slug, type: 'vendor', status: 'active', owner: w.owner.id, limit: '2' }), withKey(key))).json())
    expect(first.results).toHaveLength(2)
    expect(first.nextCursor).not.toBeNull()
    const second = pageSchema.parse(
      await (
        await app.request(searchUrl({ q: word, workspace: w.home.slug, type: 'vendor', status: 'active', owner: w.owner.id, limit: '2', cursor: first.nextCursor ?? '' }), withKey(key))
      ).json(),
    )
    expect(second.results).toHaveLength(1)
    expect(second.nextCursor).toBeNull()

    const withArchived = pageSchema.parse(await (await app.request(searchUrl({ q: word, includeArchived: 'true', type: 'page' }), withKey(key))).json())
    expect(withArchived.results.map((result) => [result.id, result.archived])).toEqual([[archived.id, true]])

    const foreignCursor = await app.request(searchUrl({ q: `${word} else`, cursor: first.nextCursor ?? '' }), withKey(key))
    expect(foreignCursor.status).toBe(400)
    expect(await foreignCursor.json()).toEqual({ error: 'invalid_cursor' })
  })

  it('keeps one record type in suggestions when asked (VEL-600)', async () => {
    const { w, key } = await routeWorld('search-route-suggest-type')
    const word = uniqueWord()
    const page = await createIn(database.db, w.homeOwner, w.home, pageInput(w, `${word} Page`))
    const vendor = await createIn(database.db, w.homeOwner, w.home, vendorInput(w, `${word} Vendor`))

    const suggested = async (parameters: Readonly<Record<string, string>>): Promise<readonly string[]> => {
      const response = await app.request(searchUrl(parameters, '/v1/search/suggest'), withKey(key))
      expect(response.status).toBe(200)
      return suggestionsSchema.parse(await response.json()).suggestions.map((suggestion) => suggestion.id)
    }

    expect(await suggested({ q: word, type: 'vendor' })).toEqual([vendor.id])
    expect(await suggested({ q: word, type: 'page' })).toEqual([page.id])
    expect([...(await suggested({ q: word }))].sort()).toEqual([page.id, vendor.id].sort())
  })

  it('refuses a malformed query string and filters the service will not use', async () => {
    const { w, key } = await routeWorld('search-route-refusals')

    const answer = async (url: string) => {
      const response = await app.request(url, withKey(key))
      return { status: response.status, body: z.object({ error: z.string() }).loose().parse(await response.json()) }
    }

    expect(await answer('/v1/search')).toMatchObject({ status: 400, body: { error: 'invalid_request' } })
    expect(await answer('/v1/search?q=a&q=b')).toMatchObject({ status: 400, body: { error: 'invalid_request' } })
    expect(await answer('/v1/search?q=a&colour=red')).toMatchObject({ status: 400, body: { error: 'invalid_request' } })
    expect(await answer('/v1/search?q=a&__proto__=x')).toMatchObject({ status: 400, body: { error: 'invalid_request' } })
    expect(await answer('/v1/search?q=a&limit=many')).toMatchObject({ status: 400, body: { error: 'invalid_request' } })
    expect(await answer('/v1/search?q=a&includeArchived=yes')).toMatchObject({ status: 400, body: { error: 'invalid_request' } })
    expect(await answer('/v1/search/suggest?q=a&status=active')).toMatchObject({ status: 400, body: { error: 'invalid_request' } })
    expect(await answer('/v1/search/suggest?q=a&type=page&type=vendor')).toMatchObject({ status: 400, body: { error: 'invalid_request' } })
    expect(await answer('/v1/search/suggest?q=a&type=spaceship')).toMatchObject({ status: 400, body: { error: 'invalid_input' } })
    expect(await answer('/v1/search?q=%20')).toMatchObject({ status: 400, body: { error: 'invalid_input' } })
    expect(await answer('/v1/search?q=a&tag=Finance')).toMatchObject({ status: 400, body: { error: 'invalid_input', issues: [{ path: 'tag' }] } })
    expect(await answer(searchUrl({ q: 'a', workspace: w.home.slug, tag: 'No such tag' }))).toMatchObject({ status: 422, body: { error: 'tag_invalid' } })
    expect(await answer('/v1/search?q=a&type=vendor&status=live')).toMatchObject({ status: 422, body: { error: 'invalid_status' } })
    expect(await answer('/v1/search?q=a&type=spaceship')).toMatchObject({ status: 400, body: { error: 'invalid_input' } })
    expect(await answer('/v1/search?q=a&limit=51')).toMatchObject({ status: 400, body: { error: 'invalid_input' } })
  })

  it('never sends the search vector in a record answer', async () => {
    const { w, session } = await routeWorld('search-route-vector')
    const word = uniqueWord()
    const records = `/v1/workspaces/${w.home.slug}/records`
    const created = await app.request(records, {
      method: 'POST',
      headers: { cookie: session.cookie, origin: testAuthConfig.url, 'content-type': 'application/json' },
      body: JSON.stringify(pageInput(w, `${word} Vector`)),
    })
    expect(created.status).toBe(201)
    const createdText = await created.text()
    const id = z.object({ record: z.object({ id: z.string() }) }).parse(JSON.parse(createdText)).record.id
    const answers = [createdText]

    for (const path of [`${records}?type=page`, `${records}/${id}`, `${records}/${id}/revisions`, `${records}/${id}/revisions/1`, searchUrl({ q: word })]) {
      const response = await app.request(path, withSession(session))
      expect(response.status, path).toBe(200)
      answers.push(await response.text())
    }

    for (const answer of answers) {
      expect(answer).not.toMatch(/search_?vector/iu)
    }
  })

  it('answers 401 without a credential', async () => {
    const response = await app.request('/v1/search?q=anything')

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'unauthenticated' })
    expect((await app.request('/v1/search/suggest?q=anything')).status).toBe(401)
  })

  it('counts against the caller’s request limit', async () => {
    // A fixed clock, so the three requests always fall in one window.
    const fixedClock = (): number => Date.UTC(2026, 11, 5, 10, 0, 30)
    const limited = createTestApp(database.db, silentLogger, testAuthConfig, FIXTURE_RECORD_TYPES, testRateLimits(database.db, {
      api_key: { requests: 2, writes: 1 },
      account: { requests: 2, writes: 1 },
      oauth_grant: { requests: 2, writes: 1 },
    }, fixedClock))
    const w = await searchWorld(database.db, 'search-route-limit')
    const key = await keyOf(w.person)

    const statuses: number[] = []

    for (let index = 0; index < 3; index += 1) {
      statuses.push((await limited.request('/v1/search?q=anything', withKey(key))).status)
    }

    expect(statuses).toEqual([200, 200, 429])
  })
})
