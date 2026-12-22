import { newRecordPath } from '../records/recordSections.ts'

/** The `view` query value that opens the plain list of pages in place of the tree. */
export const HANDBOOK_LIST_VIEW = 'list'

/** The `view` query value that opens the full tree, with its move controls and filters. */
export const HANDBOOK_ARRANGE_VIEW = 'arrange'

/** The handbook section's address with a `view`, or its landing with none. */
export function handbookViewPath(workspaceSlug: string, sectionSlug: string, view: string | null): string {
  const base = `/w/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(sectionSlug)}`

  return view === null ? base : `${base}?${new URLSearchParams({ view }).toString()}`
}

/** Where "New child page" goes: the create form, with the parent chosen. */
export function newChildPagePath(workspaceSlug: string, sectionSlug: string, parentId: string): string {
  return `${newRecordPath(workspaceSlug, sectionSlug)}?${new URLSearchParams({ parent: parentId }).toString()}`
}

/** The parent a create form starts with, from its `parent` query value. */
export const PARENT_QUERY_PARAMETER = 'parent'
