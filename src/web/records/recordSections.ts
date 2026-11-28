/**
 * Which record type each rail section lists: the one place a section is tied
 * to a type. Every record screen reads the rest from the types API, so adding
 * a section for a new type is one line here.
 *
 * TODO(LIT-27, LIT-28, LIT-30): add the handbook, vendors and systems when
 * their types exist. Until then those sections stay placeholders.
 */
const RECORD_TYPE_BY_SECTION: ReadonlyMap<string, string> = new Map([
  ['projects', 'project'],
  // The placeholder Person type, with name and email only, until LIT-31.
  ['people', 'person'],
])

/** The record type a section lists, or null for a section that is not a list of records. */
export function recordTypeForSection(sectionSlug: string): string | null {
  return RECORD_TYPE_BY_SECTION.get(sectionSlug) ?? null
}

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
