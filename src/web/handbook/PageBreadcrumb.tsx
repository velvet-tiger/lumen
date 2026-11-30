import { Link } from 'react-router'

import { useApiRead } from '../api/useApiRead.ts'
import { recordPath } from '../records/recordSections.ts'
import { fetchHandbook } from './handbookApi.ts'
import { ancestorsOf } from './treeMoves.ts'

/**
 * The pages above this one in the handbook, top first, each a link. Only the
 * pages the person can see: a draft above a viewer's page is left out, as the
 * tree leaves it out. Shows nothing until the tree has loaded, or when the
 * page is at the top.
 */
export function PageBreadcrumb({ workspaceSlug, sectionSlug, pageId }: { readonly workspaceSlug: string; readonly sectionSlug: string; readonly pageId: string }) {
  // Archived pages too, so an archived page's place still shows.
  const tree = useApiRead((signal) => fetchHandbook(workspaceSlug, { tagId: null, includeArchived: true }, signal), `${workspaceSlug}:breadcrumb:${pageId}`)

  if (tree.state.kind !== 'loaded') {
    return null
  }

  const ancestors = ancestorsOf(tree.state.value.pages, pageId)

  if (ancestors.length === 0) {
    return null
  }

  return (
    <nav aria-label="Where this page sits">
      <ol className="flex flex-wrap items-center gap-1 text-sm text-ink-muted">
        {ancestors.map((page) => (
          <li key={page.id} className="flex items-center gap-1">
            <Link className="hover:underline" to={recordPath(workspaceSlug, sectionSlug, page.id)}>
              {page.title}
            </Link>
            <span aria-hidden="true">›</span>
          </li>
        ))}
      </ol>
    </nav>
  )
}
