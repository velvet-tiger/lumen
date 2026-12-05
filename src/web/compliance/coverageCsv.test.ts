import { describe, expect, it } from 'vitest'

import type { CoverageControl, CoverageObligation, FrameworkCoverage } from '../api/coverageApi.ts'
import { coverageCsv, coverageCsvFileName, csvCell } from './coverageCsv.ts'

/** The coverage CSV (VEL-567): quoting, formula guards, and one row per piece of evidence that counts. */

function control(overrides: Partial<CoverageControl> = {}): CoverageControl {
  return { id: 'c-1', workspaceId: 'ws-1', title: 'Asset register', status: 'in_place', warnBeforeDays: 60, latestEndsOn: null, evidence: [], ...overrides }
}

function obligation(overrides: Partial<CoverageObligation> = {}): CoverageObligation {
  return {
    id: 'o-1',
    workspaceId: 'ws-1',
    title: 'Keep an asset list',
    status: 'applies',
    reference: 'A.5.9',
    group: 'Annex A.5',
    applicabilityReason: null,
    state: 'gap',
    needsWork: false,
    restrictedControls: 0,
    controls: [],
    ...overrides,
  }
}

function coverage(groups: FrameworkCoverage['coverage']['groups'], title = 'ISO 27001'): FrameworkCoverage {
  return {
    framework: { id: 'f-1', title, status: 'in_scope', workspaceId: 'ws-1' },
    contractingEntity: { key: 'literad', name: 'Literad' },
    contractingEntities: [{ key: 'literad', name: 'Literad' }],
    workspaces: [{ id: 'ws-1', slug: 'alpha', name: 'Alpha' }],
    coverage: {
      asAt: '2026-12-06',
      verdict: { ready: false, blocking: 1 },
      counts: {
        met: 0,
        expiring_soon: 0,
        evidence_expired: 0,
        no_evidence: 0,
        control_not_in_place: 0,
        cannot_confirm: 0,
        gap: 1,
        under_assessment: 0,
        not_for_entity: 0,
        not_applicable: 0,
      },
      restrictedObligations: 0,
      groups,
    },
  }
}

const HEADER =
  'Group,Reference,Obligation,State,Needs work,Applicability reason,Controls you cannot see,Control,Control status,Evidence,Collected on,Ends on,Period start,Period end'

describe('csvCell', () => {
  it('leaves a plain value alone', () => {
    expect(csvCell('Asset register')).toBe('Asset register')
    expect(csvCell('')).toBe('')
  })

  it('quotes a value with a comma, a double quote, a CR or an LF, doubling the quotes', () => {
    expect(csvCell('a, b')).toBe('"a, b"')
    expect(csvCell('the "real" list')).toBe('"the ""real"" list"')
    expect(csvCell('line one\nline two')).toBe('"line one\nline two"')
    expect(csvCell('a\rb')).toBe('"a\rb"')
  })

  it('starts a cell that a spreadsheet would run as a formula with a single quote', () => {
    expect(csvCell('=HYPERLINK("https://example.invalid")')).toBe(`"'=HYPERLINK(""https://example.invalid"")"`)
    expect(csvCell('+1')).toBe("'+1")
    expect(csvCell('-1')).toBe("'-1")
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(csvCell('\tTab')).toBe("'\tTab")
    expect(csvCell('\rx')).toBe(`"'\rx"`)
    // Only the first character matters.
    expect(csvCell('a=b')).toBe('a=b')
  })
})

describe('coverageCsv', () => {
  it('starts with a UTF-8 byte order mark, so a spreadsheet keeps non-ASCII titles', () => {
    const csv = coverageCsv(coverage([{ name: 'Tikanga Māori', obligations: [obligation({ title: 'Kaitiakitanga – data' })] }]))

    expect(csv.charCodeAt(0)).toBe(0xfeff)
    expect(csv).toContain('Tikanga Māori,A.5.9,Kaitiakitanga – data,')
  })

  it('writes the header and one row for an obligation with no control, ending each line with CRLF', () => {
    expect(coverageCsv(coverage([{ name: 'Annex A.5', obligations: [obligation()] }]))).toBe(
      `\uFEFF${HEADER}\r\nAnnex A.5,A.5.9,Keep an asset list,Gap,No,,0,,,,,,,\r\n`,
    )
  })

  it('writes one row per piece of evidence that counts, and one for a control with none', () => {
    const met = obligation({
      state: 'met',
      needsWork: true,
      restrictedControls: 2,
      controls: [
        control({
          evidence: [
            { id: 'e-1', workspaceId: 'ws-1', title: 'Q3 review', collectedOn: '2026-10-01', endsOn: '2027-10-01', periodStart: '2026-07-01', periodEnd: '2026-09-30' },
            { id: 'e-2', workspaceId: 'ws-1', title: 'Export', collectedOn: '2026-11-01', endsOn: '2027-11-01', periodStart: null, periodEnd: null },
          ],
        }),
        control({ id: 'c-2', title: 'Old spreadsheet', status: 'needs_work' }),
      ],
    })
    const lines = coverageCsv(coverage([{ name: null, obligations: [met] }])).slice(1).split('\r\n')

    expect(lines).toEqual([
      HEADER,
      ',A.5.9,Keep an asset list,Met,Yes,,2,Asset register,In place,Q3 review,2026-10-01,2027-10-01,2026-07-01,2026-09-30',
      ',A.5.9,Keep an asset list,Met,Yes,,2,Asset register,In place,Export,2026-11-01,2027-11-01,,',
      ',A.5.9,Keep an asset list,Met,Yes,,2,Old spreadsheet,Needs work,,,,,',
      '',
    ])
  })

  it('keeps the groups and obligations in the order the view shows them, and guards every cell', () => {
    const csv = coverageCsv(
      coverage([
        { name: 'A', obligations: [obligation({ id: 'o-1', reference: 'A.1', title: '=cmd|"/c calc"!A0' })] },
        { name: 'B', obligations: [obligation({ id: 'o-2', reference: 'B.1', state: 'not_applicable', applicabilityReason: 'No offices, so no physical access' })] },
      ]),
    )

    expect(csv.split('\r\n').slice(1, 3)).toEqual([
      `A,A.1,"'=cmd|""/c calc""!A0",Gap,No,,0,,,,,,,`,
      'B,B.1,Keep an asset list,Not applicable,No,"No offices, so no physical access",0,,,,,,,',
    ])
  })
})

describe('coverageCsvFileName', () => {
  it('names the framework, the contracting entity and the date', () => {
    expect(coverageCsvFileName(coverage([], 'ISO/IEC 27001:2022'))).toBe('iso-iec-27001-2022-literad-2026-12-06-coverage.csv')
    expect(coverageCsvFileName(coverage([], '!!!'))).toBe('framework-literad-2026-12-06-coverage.csv')
  })
})
