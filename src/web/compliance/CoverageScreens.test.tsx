import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ServedSections } from '../api/sectionsApi.ts'
import type { Session } from '../session/session.ts'
import { refusal, stubApi } from '../testing/fakeApi.ts'
import type { ApiHandler } from '../testing/fakeApi.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'
import { withDefaultLayout } from '../testing/recordTypes.ts'
import { fakeSectionsSource, testRail } from '../testing/sections.ts'
import { localCalendarDate } from './coveragePaths.ts'

/**
 * The Coverage link on a Framework and the coverage view (VEL-567), against a
 * stubbed API with a rail that lists the compliance types.
 */

const complianceRail: ServedSections = {
  ...testRail,
  sections: [
    ...testRail.sections.slice(0, 4),
    { slug: 'frameworks', label: 'Frameworks', icon: 'scale', shows: { kind: 'records', recordType: 'framework', homeWorkspace: null } },
    { slug: 'obligations', label: 'Obligations', icon: 'list-checks', shows: { kind: 'records', recordType: 'obligation', homeWorkspace: null } },
    { slug: 'controls', label: 'Controls', icon: 'shield-check', shows: { kind: 'records', recordType: 'control', homeWorkspace: null } },
    ...testRail.sections.slice(4),
  ],
}

const session: Session = {
  account: { name: 'Viewer Person', email: 'viewer@example.invalid' },
  workspaces: [
    { id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'viewer' },
    { id: 'ws-2', slug: 'beta', name: 'Beta', role: 'editor' },
  ],
  canViewAuditLog: false,
  platformAdmin: false,
}

function render(path: string) {
  return renderApp(fakeSessionSource({ session }), path, undefined, fakeSectionsSource({ rail: complianceRail }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function entity(key: string, name: string) {
  return { id: `ce-${key}`, key, name, archived: false, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }
}

const ZERO_COUNTS = {
  met: 0,
  expiring_soon: 0,
  evidence_expired: 0,
  no_evidence: 0,
  control_not_in_place: 0,
  cannot_confirm: 0,
  gap: 0,
  under_assessment: 0,
  not_for_entity: 0,
  not_applicable: 0,
}

function obligation(id: string, reference: string, title: string, state: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    workspaceId: 'ws-1',
    title,
    status: 'applies',
    reference,
    group: null,
    applicabilityReason: null,
    state,
    needsWork: false,
    restrictedControls: 0,
    controls: [],
    ...overrides,
  }
}

const assetRegister = {
  id: 'c-1',
  workspaceId: 'ws-2',
  title: 'Asset register',
  status: 'in_place',
  warnBeforeDays: 60,
  latestEndsOn: '2027-10-01',
  evidence: [{ id: 'e-1', workspaceId: 'ws-2', title: 'Q3 review', collectedOn: '2026-10-01', endsOn: '2027-10-01', periodStart: null, periodEnd: null }],
}

function coverageAnswer(entityKey = 'literad', asAt = '2026-12-06') {
  return {
    framework: { id: 'f-1', title: 'ISO 27001', status: 'in_scope', workspaceId: 'ws-1' },
    contractingEntity: { key: entityKey, name: entityKey === 'literad' ? 'Literad' : 'Nextrad' },
    contractingEntities: [
      { key: 'literad', name: 'Literad' },
      { key: 'nextrad', name: 'Nextrad' },
    ],
    workspaces: [
      { id: 'ws-1', slug: 'alpha', name: 'Alpha' },
      { id: 'ws-2', slug: 'beta', name: 'Beta' },
    ],
    coverage: {
      asAt,
      verdict: { ready: false, blocking: 3 },
      counts: { ...ZERO_COUNTS, met: 1, cannot_confirm: 1, not_applicable: 1 },
      restrictedObligations: 1,
      groups: [
        {
          name: 'Annex A.5',
          obligations: [
            obligation('o-1', 'A.5.9', 'Keep an asset list', 'met', { needsWork: true, controls: [assetRegister] }),
            obligation('o-2', 'A.5.10', 'Use assets acceptably', 'cannot_confirm', { restrictedControls: 1 }),
          ],
        },
        { name: 'Annex A.7', obligations: [obligation('o-3', 'A.7.1', 'Physical perimeter', 'not_applicable', { applicabilityReason: 'We have no offices.' })] },
      ],
    },
  }
}

const COVERAGE_PATH = '/v1/workspaces/alpha/records/f-1/coverage'

function coverageApi(entities: readonly ReturnType<typeof entity>[], coverage: ApiHandler = () => Response.json(coverageAnswer())) {
  return stubApi({
    'GET /v1/contracting-entities': () => Response.json({ contractingEntities: entities }),
    [`GET ${COVERAGE_PATH}`]: coverage,
  })
}

describe('the Coverage link (VEL-567)', () => {
  const frameworkType = {
    type: {
      name: 'framework',
      statuses: ['considering', 'in_scope', 'retired'],
      reviewIntervalMonths: 12,
      reviewIntervalField: null,
      hasClassification: false,
      fixedClassification: null,
      ownerRequired: true,
      links: [],
      externalRefs: [],
      sortableDateFields: [],
      defaultSort: 'updated',
      listColumns: [],
      hiddenStatuses: ['retired'],
      editorOnlyStatuses: [],
      bodyRequired: false,
      acceptsAttachments: true,
      fieldsSchema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: { kind: { type: 'string', enum: ['standard', 'regulation'], title: 'Kind' } },
        required: ['kind'],
        additionalProperties: false,
      },
    },
    classifications: ['none', 'internal'],
  }
  const framework = {
    id: 'f-1',
    workspaceId: 'ws-1',
    type: 'framework',
    title: 'ISO 27001',
    slug: 'iso-27001',
    status: 'in_scope',
    ownerId: null,
    body: '',
    fields: { kind: 'standard' },
    classification: null,
    reviewBy: '2027-12-06',
    revision: 1,
    archivedAt: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    tags: [],
  }

  function detailHandlers(record: Record<string, unknown>): Record<string, ApiHandler> {
    return {
      'GET /v1/record-types/framework': () => Response.json(withDefaultLayout(frameworkType)),
      'GET /v1/owner-candidates': () => Response.json({ candidates: [] }),
      'GET /v1/workspaces/alpha/records/f-1': () => Response.json({ record }),
      'GET /v1/workspaces/alpha/records/f-1/links': () => Response.json({ outgoing: [], incoming: [], truncated: false }),
      'GET /v1/workspaces/alpha/records/f-1/revisions': () => Response.json({ revisions: [], nextCursor: null, hiddenCount: 0 }),
      'GET /v1/workspaces/alpha/records/f-1/link-changes': () => Response.json({ changes: [], nextCursor: null }),
      'GET /v1/workspaces/alpha/records/f-1/attachments': () => Response.json({ attachments: [], truncated: false, maxBytes: 26_214_400 }),
    }
  }

  it('is not on a retired or an archived Framework, which have no coverage', async () => {
    for (const record of [{ ...framework, status: 'retired' }, { ...framework, archivedAt: '2026-12-01T00:00:00.000Z' }]) {
      stubApi(detailHandlers(record))
      const { unmount } = render('/w/alpha/frameworks/f-1')

      await screen.findByText('Kind')
      expect(screen.queryByRole('link', { name: 'Coverage' })).not.toBeInTheDocument()
      unmount()
      vi.unstubAllGlobals()
    }
  })

  it('shows on a Framework, to a viewer too, and opens its coverage view', async () => {
    const api = stubApi({
      ...detailHandlers(framework),
      'GET /v1/contracting-entities': () => Response.json({ contractingEntities: [entity('literad', 'Literad')] }),
      [`GET ${COVERAGE_PATH}`]: () => Response.json(coverageAnswer()),
    })
    const { user, router } = render('/w/alpha/frameworks/f-1')

    const link = await screen.findByRole('link', { name: 'Coverage' })
    // A viewer gets no controls that change the record.
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument()

    await user.click(link)

    expect(router.state.location.pathname).toBe('/w/alpha/frameworks/f-1/coverage')
    expect(await screen.findByRole('heading', { name: /ISO 27001 for Literad/u })).toBeInTheDocument()
    expect(api.sent('GET', COVERAGE_PATH).length).toBeGreaterThan(0)
  })

  it('is not a screen under a section that lists another type', async () => {
    stubApi({})
    render('/w/alpha/obligations/o-1/coverage')

    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument()
  })
})

describe('the coverage view (VEL-567)', () => {
  it('shows the verdict, a count per state, and the obligations by group with their controls, for the only entity and today', async () => {
    const api = coverageApi([entity('literad', 'Literad')])
    render('/w/alpha/frameworks/f-1/coverage')

    await screen.findByRole('heading', { name: /ISO 27001 for Literad/u })

    // One entity: no picker, and it is asked for by key. Today is the as-at date.
    expect(screen.queryByRole('combobox', { name: 'Contracting entity' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('As at')).toHaveValue(localCalendarDate(new Date()))
    expect(api.sent('GET', COVERAGE_PATH).at(-1)?.query).toBe(new URLSearchParams({ contractingEntity: 'literad', asAt: localCalendarDate(new Date()) }).toString())

    expect(screen.getByText('Not ready')).toBeInTheDocument()
    expect(screen.getByText(/3 obligations stop it\./u)).toBeInTheDocument()
    expect(screen.getByText(/1 obligation of this framework sit in workspaces you cannot open/u)).toBeInTheDocument()

    const counts = screen.getByLabelText('Obligations by state')
    const count = (label: string) => within(counts).getByText(label).nextElementSibling?.textContent
    expect(count('Met')).toBe('1')
    expect(count('Cannot confirm')).toBe('1')
    expect(count('Gap')).toBe('0')
    expect(within(counts).getAllByRole('term')).toHaveLength(10)

    // Groups in the order served.
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      expect.stringContaining('ISO 27001'),
      'Annex A.5',
      'Annex A.7',
    ])

    const annex5 = screen.getByRole('region', { name: 'Annex A.5' })
    const [, met, unconfirmed] = within(annex5).getAllByRole('row')

    if (met === undefined || unconfirmed === undefined) {
      throw new Error('The Annex A.5 table has too few rows.')
    }

    expect(within(met).getByRole('link', { name: 'Keep an asset list' })).toHaveAttribute('href', '/w/alpha/obligations/o-1')
    expect(within(met).getByText('Met')).toBeInTheDocument()
    expect(within(met).getByText('Needs work')).toBeInTheDocument()
    // The control opens in its own workspace.
    expect(within(met).getByRole('link', { name: 'Asset register' })).toHaveAttribute('href', '/w/beta/controls/c-1')

    expect(within(unconfirmed).getByText('Cannot confirm')).toBeInTheDocument()
    expect(within(unconfirmed).getByText('1 control you cannot open')).toBeInTheDocument()
    expect(within(unconfirmed).queryByText('Needs work')).not.toBeInTheDocument()

    const annex7 = screen.getByRole('region', { name: 'Annex A.7' })
    expect(within(annex7).getByText('Not applicable')).toBeInTheDocument()
    expect(within(annex7).getByText('We have no offices.')).toBeInTheDocument()
  })

  it('offers a picker when there is more than one entity, and reads again for another entity and another date', async () => {
    const api = coverageApi([entity('literad', 'Literad'), entity('nextrad', 'Nextrad')], (request) => {
      const query = new URLSearchParams(request.query)

      return Response.json(coverageAnswer(query.get('contractingEntity') ?? 'literad', query.get('asAt') ?? '2026-12-06'))
    })
    const { user, router } = render('/w/alpha/frameworks/f-1/coverage?asAt=2026-06-30')

    const picker = await screen.findByRole('combobox', { name: 'Contracting entity' })
    await screen.findByRole('heading', { name: /ISO 27001 for Literad/u })
    expect(picker).toHaveValue('literad')
    expect(screen.getByLabelText('As at')).toHaveValue('2026-06-30')

    await user.selectOptions(picker, 'nextrad')

    await screen.findByRole('heading', { name: /ISO 27001 for Nextrad/u })
    expect(new URLSearchParams(api.sent('GET', COVERAGE_PATH).at(-1)?.query).get('contractingEntity')).toBe('nextrad')
    expect(router.state.location.search).toContain('entity=nextrad')

    // A date picker reports a whole date at once.
    fireEvent.change(screen.getByLabelText('As at'), { target: { value: '2026-03-31' } })

    await waitFor(() => expect(new URLSearchParams(api.sent('GET', COVERAGE_PATH).at(-1)?.query).get('asAt')).toBe('2026-03-31'))
    expect(new URLSearchParams(api.sent('GET', COVERAGE_PATH).at(-1)?.query).get('contractingEntity')).toBe('nextrad')
  })

  it('says there is nothing to judge when there are no contracting entities, and asks for no coverage', async () => {
    const api = coverageApi([])
    render('/w/alpha/frameworks/f-1/coverage')

    expect(await screen.findByText(/There are no current contracting entities/u)).toBeInTheDocument()
    expect(api.sent('GET', COVERAGE_PATH)).toEqual([])
  })

  it('says why when the route refuses', async () => {
    coverageApi([entity('literad', 'Literad')], () => refusal(409, 'framework_retired'))
    render('/w/alpha/frameworks/f-1/coverage')

    expect(await screen.findByText('This framework is retired, so it has no coverage.')).toBeInTheDocument()
  })

  it('downloads the view as CSV, built in the browser', async () => {
    coverageApi([entity('literad', 'Literad')])
    const made: Blob[] = []
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn((blob: Blob) => (made.push(blob), 'blob:coverage')), revokeObjectURL: vi.fn() }))
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    const { user } = render('/w/alpha/frameworks/f-1/coverage')

    await user.click(await screen.findByRole('button', { name: 'Download CSV' }))

    expect(clicked).toHaveBeenCalledTimes(1)
    expect(clicked.mock.contexts[0]).toHaveProperty('download', 'iso-27001-literad-2026-12-06-coverage.csv')
    const [blob] = made

    if (blob === undefined) {
      throw new Error('No CSV was made.')
    }

    // Blob.text() drops a byte order mark, so the bytes are checked.
    expect([...new Uint8Array(await blob.arrayBuffer()).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    const lines = (await blob.text()).split('\r\n')
    expect(lines[0]).toMatch(/^Group,Reference,Obligation,State,/u)
    expect(lines).toContain('Annex A.5,A.5.9,Keep an asset list,Met,Yes,,0,Asset register,In place,Q3 review,2026-10-01,2027-10-01,,')
    expect(lines).toContain('Annex A.5,A.5.10,Use assets acceptably,Cannot confirm,No,,1,,,,,,,')
  })
})
