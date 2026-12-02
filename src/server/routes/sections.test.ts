import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { serverInstanceContract } from '../../instance/server/instance.ts'
import { PERSON_RECORD_TYPE } from '../records/recordTypes.ts'
import { createTestApp, testApiKeyService, testAuthConfig } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam } from '../testing/records.ts'
import { addMembership, signInPerson } from '../testing/workspaces.ts'

/** `GET /v1/sections` over HTTP against real Postgres (VEL-586). */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const servedSchema = z
  .object({
    sections: z.array(
      z
        .object({
          slug: z.string(),
          label: z.string(),
          icon: z.string(),
          shows: z.discriminatedUnion('kind', [
            z.object({ kind: z.literal('records'), recordType: z.string(), homeWorkspace: z.string().nullable() }).strict(),
            z.object({ kind: z.literal('search') }).strict(),
            z.object({ kind: z.literal('settings') }).strict(),
          ]),
        })
        .strict(),
    ),
    landingSection: z.string(),
  })
  .strict()

describe('GET /v1/sections', () => {
  it('serves the instance rail to a session, uncached, with the People section at home in the person directory', async () => {
    const app = createTestApp(database.db, silentLogger)
    const t = await createRecordTeam(database.db, 'sections-session')
    const person = await signInPerson(database.db, app, 'sections-session-member')
    await addMembership(database.db, t.workspace.id, person.accountId, 'viewer')

    const response = await app.request('/v1/sections', { headers: { cookie: person.cookie, origin: testAuthConfig.url } })

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const served = servedSchema.parse(await response.json())
    expect(served.sections.map((section) => [section.slug, section.label, section.icon])).toEqual(
      serverInstanceContract.sections.sections.map((section) => [section.slug, section.label, section.icon]),
    )
    expect(served.landingSection).toBe(serverInstanceContract.sections.landingSection)

    for (const section of served.sections) {
      if (section.shows.kind === 'records') {
        const expected = section.shows.recordType === PERSON_RECORD_TYPE ? serverInstanceContract.settings.personDirectory.slug : null
        expect(section.shows.homeWorkspace, section.slug).toBe(expected)
      }
    }

    expect(served.sections.some((section) => section.shows.kind === 'records' && section.shows.recordType === PERSON_RECORD_TYPE)).toBe(true)
  })

  it('serves the same rail to an API key', async () => {
    const app = createTestApp(database.db, silentLogger)
    const t = await createRecordTeam(database.db, 'sections-key')
    const key = await testApiKeyService(database.db).createMine(t.viewer, { name: 'Rail reader', role: 'viewer' })
    if (key.kind === 'refused') {
      throw new Error(`Could not create the key: ${key.refusal}`)
    }

    const response = await app.request('/v1/sections', { headers: { authorization: `Bearer ${key.value.secret}` } })

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(servedSchema.parse(await response.json()).landingSection).toBe(serverInstanceContract.sections.landingSection)
  })

  it('answers 401 without a credential', async () => {
    const app = createTestApp(database.db, silentLogger)

    const response = await app.request('/v1/sections')

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'unauthenticated' })
  })
})
