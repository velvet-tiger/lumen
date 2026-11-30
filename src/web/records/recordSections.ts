/**
 * Which record type each rail section lists: the one place a section is tied
 * to a type. Every record screen reads the rest from the types API, so adding
 * a section for a new type is one line here.
 *
 * TODO(LIT-27): add the handbook when the Page type exists. Until then that
 * section stays a placeholder.
 */
const RECORD_TYPE_BY_SECTION: ReadonlyMap<string, string> = new Map([
  ['vendors', 'vendor'],
  ['projects', 'project'],
  ['systems', 'system'],
  ['people', 'person'],
])

/** The type of a Person record, which has a page of its own (plan §5.3). */
export const PERSON_TYPE_NAME = 'person'

/**
 * The one workspace that holds a section's records, for a type that lives in
 * one place. People live in Company (plan §3), so the People section of any
 * other workspace points there.
 */
const HOME_WORKSPACE_BY_SECTION: ReadonlyMap<string, string> = new Map([['people', 'company']])

/** The record type a section lists, or null for a section that is not a list of records. */
export function recordTypeForSection(sectionSlug: string): string | null {
  return RECORD_TYPE_BY_SECTION.get(sectionSlug) ?? null
}

/** The section that lists a record type, or null for a type no section lists. */
export function sectionForRecordType(typeName: string): string | null {
  return [...RECORD_TYPE_BY_SECTION].find(([, type]) => type === typeName)?.[0] ?? null
}

/** The workspace that holds every record of a section, or null when each workspace has its own. */
export function homeWorkspaceForSection(sectionSlug: string): string | null {
  return HOME_WORKSPACE_BY_SECTION.get(sectionSlug) ?? null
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
