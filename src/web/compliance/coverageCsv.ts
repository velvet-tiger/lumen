import type { CoverageControl, CoverageObligation, FrameworkCoverage } from '../api/coverageApi.ts'
import { statusLabel } from '../records/recordLabels.ts'
import { COVERAGE_STATE_LABELS } from './coverageLabels.ts'

/**
 * The coverage view as CSV, built in the browser (compliance design §7.4).
 * One row for each piece of evidence that counts, under its control, under
 * its obligation. An obligation with no visible relevant control, and a
 * control with no evidence that counts, still get one row, so every
 * obligation appears.
 *
 * Fields follow RFC 4180: a field holding a comma, a double quote, a CR or an
 * LF is quoted, with each double quote doubled. A spreadsheet runs a cell
 * that starts with `=`, `+`, `-` or `@` as a formula, and some also treat a
 * leading tab or CR that way, so such a cell starts with a single quote.
 * Titles and references come from people and agents, so any of them could.
 */

const HEADER = [
  'Group',
  'Reference',
  'Obligation',
  'State',
  'Needs work',
  'Applicability reason',
  'Controls you cannot see',
  'Control',
  'Control status',
  'Evidence',
  'Collected on',
  'Ends on',
  'Period start',
  'Period end',
] as const

const FORMULA_START = /^[=+\-@\t\r]/u
const NEEDS_QUOTES = /[",\r\n]/u

/** One cell, made safe to open in a spreadsheet and quoted when it must be. Pure. */
export function csvCell(value: string): string {
  const guarded = FORMULA_START.test(value) ? `'${value}` : value

  return NEEDS_QUOTES.test(guarded) ? `"${guarded.replaceAll('"', '""')}"` : guarded
}

function obligationCells(group: string | null, obligation: CoverageObligation): readonly string[] {
  return [
    group ?? '',
    obligation.reference ?? '',
    obligation.title,
    COVERAGE_STATE_LABELS[obligation.state],
    obligation.needsWork ? 'Yes' : 'No',
    obligation.applicabilityReason ?? '',
    String(obligation.restrictedControls),
  ]
}

function controlRows(control: CoverageControl): readonly (readonly string[])[] {
  const head = [control.title, statusLabel(control.status)]

  if (control.evidence.length === 0) {
    return [[...head, '', '', '', '', '']]
  }

  return control.evidence.map((item) => [...head, item.title, item.collectedOn, item.endsOn, item.periodStart ?? '', item.periodEnd ?? ''])
}

function obligationRows(group: string | null, obligation: CoverageObligation): readonly (readonly string[])[] {
  const cells = obligationCells(group, obligation)

  if (obligation.controls.length === 0) {
    return [[...cells, '', '', '', '', '', '', '']]
  }

  return obligation.controls.flatMap((control) => controlRows(control).map((row) => [...cells, ...row]))
}

/** Tells a spreadsheet such as Excel the file is UTF-8, so a title such as "Māori data" opens as written. */
const UTF8_BYTE_ORDER_MARK = '\uFEFF'

/** The whole CSV: a byte order mark, then lines ending CRLF as RFC 4180 asks. Pure. */
export function coverageCsv(value: FrameworkCoverage): string {
  const rows = [HEADER, ...value.coverage.groups.flatMap((group) => group.obligations.flatMap((obligation) => obligationRows(group.name, obligation)))]

  return UTF8_BYTE_ORDER_MARK + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

/** A file name for the download, from the framework, the contracting entity and the date. Pure. */
export function coverageCsvFileName(value: FrameworkCoverage): string {
  const slug = (text: string): string =>
    text
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, '-')
      .replaceAll(/^-|-$/gu, '')

  const title = slug(value.framework.title)

  return `${title === '' ? 'framework' : title}-${slug(value.contractingEntity.key)}-${value.coverage.asAt}-coverage.csv`
}
