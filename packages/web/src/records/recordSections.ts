/**
 * Paths to the record screens, and the core record types some screens treat
 * specially. Which section lists which type comes from the served rail
 * (`shell/sections.ts`, VEL-586), so every record screen reads it from there
 * and from the types API.
 */

/** The type of a handbook Page, which sits in the handbook tree (plan §5.3). */
export const PAGE_TYPE_NAME = 'page'

/** The type of a Person record, which has a page of its own (plan §5.3). */
export const PERSON_TYPE_NAME = 'person'

/** The path of one record's detail screen. */
export function recordPath(workspaceSlug: string, sectionSlug: string, recordId: string): string {
  return `/w/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(sectionSlug)}/${encodeURIComponent(recordId)}`
}

export function editRecordPath(workspaceSlug: string, sectionSlug: string, recordId: string): string {
  return `${recordPath(workspaceSlug, sectionSlug, recordId)}/edit`
}

/** Record ids are UUIDs, so `new` never names a record. */
export const NEW_RECORD_SEGMENT = 'new'

export function newRecordPath(workspaceSlug: string, sectionSlug: string): string {
  return `/w/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(sectionSlug)}/${NEW_RECORD_SEGMENT}`
}
