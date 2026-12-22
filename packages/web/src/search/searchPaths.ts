import { recordPath } from '../records/recordSections.ts'
import type { SearchQuery } from './searchApi.ts'
import { sectionForRecordType, sectionPath } from '../shell/sections.ts'
import type { Rail } from '../shell/sections.ts'

/** The results page for `text`, under the search section of a workspace. */
export function searchResultsPath(workspaceSlug: string, searchSectionSlug: string, text: string): string {
  return `${sectionPath(workspaceSlug, searchSectionSlug)}?${new URLSearchParams({ q: text }).toString()}`
}

/**
 * The detail screen of a found record, in its own workspace, under the
 * section that lists its type. Null when no section lists the type, so
 * there is no screen to open.
 */
export function foundRecordPath(rail: Rail, found: { readonly id: string; readonly type: string; readonly workspace: { readonly slug: string } }): string | null {
  const section = sectionForRecordType(rail, found.type)

  return section === undefined ? null : recordPath(found.workspace.slug, section.slug, found.id)
}

/** The search the URL asks for. A tag needs a workspace and a status needs a type, so either alone is dropped. */
export function searchQueryFrom(params: URLSearchParams): SearchQuery {
  const value = (name: string): string | null => {
    const raw = params.get(name)

    return raw === null || raw === '' ? null : raw
  }
  const workspace = value('workspace')
  const type = value('type')

  return {
    q: (params.get('q') ?? '').trim(),
    workspace,
    type,
    status: type === null ? null : value('status'),
    tag: workspace === null ? null : value('tag'),
    includeArchived: params.get('includeArchived') === 'true',
  }
}

/** The URL parameters for a search. Empty filters are left out, so the URL stays short. */
export function searchUrlParameters(query: SearchQuery): URLSearchParams {
  const params = new URLSearchParams()
  const entries: readonly (readonly [string, string | null])[] = [
    ['q', query.q === '' ? null : query.q],
    ['workspace', query.workspace],
    ['type', query.type],
    ['status', query.status],
    ['tag', query.tag],
    ['includeArchived', query.includeArchived ? 'true' : null],
  ]

  for (const [name, value] of entries) {
    if (value !== null) {
      params.set(name, value)
    }
  }

  return params
}
