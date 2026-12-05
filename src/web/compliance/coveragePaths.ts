import { recordPath } from '../records/recordSections.ts'

/** The type of a Framework, the only record with a coverage view (compliance design §7). */
export const FRAMEWORK_TYPE_NAME = 'framework'

/** The types the coverage view links to, so a row can open its record. */
export const OBLIGATION_TYPE_NAME = 'obligation'
export const CONTROL_TYPE_NAME = 'control'

export const COVERAGE_SEGMENT = 'coverage'

/** A retired Framework has no coverage view (compliance design §7). */
export const FRAMEWORK_RETIRED_STATUS = 'retired'

/** Whether a record has a coverage view: a Framework that is neither archived nor retired. Pure. */
export function hasCoverage(record: { readonly type: string; readonly status: string; readonly archivedAt: string | null }): boolean {
  return record.type === FRAMEWORK_TYPE_NAME && record.status !== FRAMEWORK_RETIRED_STATUS && record.archivedAt === null
}

/** The coverage view of one Framework, under the section that lists it. */
export function coveragePath(workspaceSlug: string, sectionSlug: string, frameworkId: string): string {
  return `${recordPath(workspaceSlug, sectionSlug, frameworkId)}/${COVERAGE_SEGMENT}`
}

/** Today in the person's own time zone, as YYYY-MM-DD: the as-at date the view opens on. Pure apart from `now`. */
export function localCalendarDate(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')

  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}
