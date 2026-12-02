import { afterEach, describe, expect, it, vi } from 'vitest'

import { stubApi } from '../testing/fakeApi.ts'
import { refusalMessage } from './refusalMessages.ts'
import { createApiSectionsSource, parseServedSections, SECTIONS_URL, SectionsParseError, SectionsRefusedError } from './sectionsApi.ts'

const served = {
  sections: [
    { slug: 'guides', label: 'Guides', icon: 'book-open', shows: { kind: 'records', recordType: 'page', homeWorkspace: null } },
    { slug: 'staff', label: 'Staff', icon: 'users', shows: { kind: 'records', recordType: 'person', homeWorkspace: 'head-office' } },
    { slug: 'admin', label: 'Admin', icon: 'settings', shows: { kind: 'settings' } },
  ],
  landingSection: 'guides',
}

function serve(body: unknown, status = 200) {
  return stubApi({ [`GET ${SECTIONS_URL}`]: () => Response.json(body, { status }) })
}

const read = () => createApiSectionsSource().getSections(new AbortController().signal)

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the API sections source', () => {
  it('reads the served rail', async () => {
    const api = serve(served)

    await expect(read()).resolves.toEqual(served)
    expect(api.sent('GET', SECTIONS_URL)).toHaveLength(1)
  })

  it.each([
    ['an icon the web cannot draw', { ...served, sections: [{ ...served.sections[0], icon: 'rocket' }, served.sections[2]] }],
    ['a kind the web does not know', { ...served, sections: [served.sections[0], { slug: 'feed', label: 'Feed', icon: 'boxes', shows: { kind: 'feed' } }, served.sections[2]] }],
    ['a records section with no home workspace field', { ...served, sections: [{ ...served.sections[0], shows: { kind: 'records', recordType: 'page' } }, served.sections[2]] }],
    ['an unknown field', { ...served, extra: true }],
    ['a landing section that is not served', { ...served, landingSection: 'missing' }],
    ['no settings section', { ...served, sections: served.sections.slice(0, 2) }],
    ['two sections with one slug', { ...served, sections: [...served.sections, served.sections[0]] }],
  ])('refuses %s', async (_name, body) => {
    serve(body)

    await expect(read()).rejects.toThrow(`GET ${SECTIONS_URL} returned an unexpected body.`)
  })

  it('rejects a refusal with its code and the message a person reads', async () => {
    serve({ error: 'unauthenticated' }, 401)

    const refused = await read().then(
      () => null,
      (error: unknown) => error,
    )

    expect(refused).toBeInstanceOf(SectionsRefusedError)
    expect(refused).toMatchObject({ status: 401, code: 'unauthenticated', message: refusalMessage('unauthenticated') })
  })
})

describe('parseServedSections', () => {
  it('returns a valid rail as it is', () => {
    expect(parseServedSections(served)).toEqual(served)
  })

  it('names the problem in a rail it refuses', () => {
    expect(() => parseServedSections({ ...served, landingSection: 'missing' })).toThrow(SectionsParseError)
    expect(() => parseServedSections({ ...served, landingSection: 'missing' })).toThrow('The landing section must be one of the sections')
  })
})
