import { newRecordPath } from '../records/recordSections.ts'

/** The `view` query value that opens the plain list of pages in place of the tree. */
export const HANDBOOK_LIST_VIEW = 'list'

/** Where "New child page" goes: the create form, with the parent chosen. */
export function newChildPagePath(workspaceSlug: string, sectionSlug: string, parentId: string): string {
  return `${newRecordPath(workspaceSlug, sectionSlug)}?${new URLSearchParams({ parent: parentId }).toString()}`
}

/** The parent a create form starts with, from its `parent` query value. */
export const PARENT_QUERY_PARAMETER = 'parent'
