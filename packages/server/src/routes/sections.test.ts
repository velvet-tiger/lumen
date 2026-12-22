import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { SECTION_ICON_NAMES as SERVER_ICON_NAMES, parseInstanceSections } from '../instance/sections.ts'
import { SECTION_ICON_NAMES as WEB_ICON_NAMES, parseServedSections } from '../../../web/src/api/sectionsApi.ts'
import type { ServedRailEntry, ServedSection } from '../../../web/src/api/sectionsApi.ts'
import { NEW_RECORD_SEGMENT } from '../../../web/src/records/recordSections.ts'
import { FIXTURE_PANEL_KEY, FIXTURE_SCREEN_KEY } from '../../../web/src/testing/fixtureKeys.ts'
import { PERSON_RECORD_TYPE } from '../records/recordTypes.ts'
import { createTestApp, testApiKeyService, testAuthConfig } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { fixtureInstance } from '../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam } from '../testing/records.ts'
import { addMembership, signInPerson } from '../testing/workspaces.ts'

/**
 * `GET /v1/sections` over HTTP against real Postgres (VEL-586). The answer is
 * read with the web's own parser, so a rail the server serves but the web
 * would refuse fails here.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

/** A rail's entries as slugs, labels and icons, with a group's sections nested under it. */
type OutlineEntry = { readonly slug: string; readonly label: string; readonly icon?: unknown; readonly sections?: readonly OutlineEntry[] }

function outline(entries: readonly OutlineEntry[]): unknown {
  return entries.map((entry) =>
    entry.sections === undefined ? [entry.slug, entry.label, entry.icon] : { slug: entry.slug, label: entry.label, sections: outline(entry.sections) },
  )
}

/** Every section of a served rail, a group's sections in its place. */
function allSections(entries: readonly ServedRailEntry[]): readonly ServedSection[] {
  return entries.flatMap((entry): readonly ServedSection[] => ('sections' in entry ? entry.sections : [entry]))
}

describe('GET /v1/sections', () => {
  it('serves the instance rail to a session, uncached, with no home workspace on any section', async () => {
    const app = createTestApp(database.db, silentLogger)
    const t = await createRecordTeam(database.db, 'sections-session')
    const person = await signInPerson(database.db, app, 'sections-session-member')
    await addMembership(database.db, t.workspace.id, person.accountId, 'viewer')

    const response = await app.request('/v1/sections', { headers: { cookie: person.cookie, origin: testAuthConfig.url } })

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const served = parseServedSections(await response.json())
    expect(outline(served.sections)).toEqual(outline(fixtureInstance.sections.sections))
    expect(served.landingSection).toBe(fixtureInstance.sections.landingSection)
    // The web's parser read the activity section too (VEL-551).
    expect(allSections(served.sections).filter((section) => section.shows.kind === 'activity').map((section) => section.slug)).toEqual(['changes'])

    for (const section of allSections(served.sections)) {
      if (section.shows.kind === 'records') {
        // No home workspace: People lists the Persons of the workspace being viewed (ADR-0031).
        expect(Object.keys(section.shows).sort(), section.slug).toEqual(['kind', 'recordType'])
      }
    }

    expect(allSections(served.sections).some((section) => section.shows.kind === 'records' && section.shows.recordType === PERSON_RECORD_TYPE)).toBe(true)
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
    expect(parseServedSections(await response.json()).landingSection).toBe(fixtureInstance.sections.landingSection)
  })

  it('names the screens and panels of the instance, by the keys the web’s fixture gives components for (ADR-0034)', async () => {
    const app = createTestApp(database.db, silentLogger)
    const person = await signInPerson(database.db, app, 'sections-panels-member')

    const served = parseServedSections(await (await app.request('/v1/sections', { headers: { cookie: person.cookie, origin: testAuthConfig.url } })).json())

    expect(allSections(served.sections).flatMap((section) => (section.shows.kind === 'screen' ? [section.shows.screen] : []))).toEqual([FIXTURE_SCREEN_KEY])
    expect(served.panels).toEqual([FIXTURE_PANEL_KEY])
  })

  it('answers 401 without a credential', async () => {
    const app = createTestApp(database.db, silentLogger)

    const response = await app.request('/v1/sections')

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'unauthenticated' })
  })
})

// The contract between the server's rail and the web that reads it. Server
// code cannot be imported by the web, so these lists are kept in step by hand.
describe('the rail contract with the web', () => {
  it('names the same icons on both sides', () => {
    expect([...WEB_ICON_NAMES]).toEqual([...SERVER_ICON_NAMES])
  })

  it('refuses a section slug that the web reserves for the create screen', () => {
    const rail = {
      sections: [
        { slug: NEW_RECORD_SEGMENT, label: 'Guides', icon: 'book-open', shows: { kind: 'records', recordType: 'page' } },
        { slug: 'admin', label: 'Admin', icon: 'settings', shows: { kind: 'settings' } },
      ],
      landingSection: 'admin',
    }

    expect(() => parseInstanceSections(rail, { recordTypeNames: ['page'] })).toThrow(`sections.0.slug must not be "${NEW_RECORD_SEGMENT}"`)
  })
})
