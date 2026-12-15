import { Navigate } from 'react-router'

import { useApiRead } from '../api/useApiRead.ts'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { recordPath } from '../records/recordSections.ts'
import type { Workspace } from '../session/session.ts'
import type { Section } from '../shell/sections.ts'
import { fetchHandbook } from './handbookApi.ts'
import type { HandbookPage } from './handbookApi.ts'
import { HandbookHeader } from './HandbookHeader.tsx'

/**
 * Where the handbook section opens: its first page, in place. The sidebar
 * holds the tree. While the tree loads, when it cannot be read, or when the
 * handbook has no pages, the screen says so under the section's heading.
 */
export function HandbookLanding({ workspace, section }: { readonly workspace: Workspace; readonly section: Section }) {
  const tree = useApiRead((signal) => fetchHandbook(workspace.slug, { tagId: null, includeArchived: false }, signal), `${workspace.slug}:handbook-landing`)
  const first = tree.state.kind === 'loaded' ? firstPage(tree.state.value.pages) : null

  if (first !== null) {
    return <Navigate replace to={recordPath(workspace.slug, section.slug, first.id)} />
  }

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      <HandbookHeader workspace={workspace} section={section} />
      {tree.state.kind === 'loaded' ? <p className="text-ink-muted">No pages yet.</p> : <ReadStatus state={tree.state} what="the handbook" />}
    </div>
  )
}

/** The first page at the top of the tree. A detached page sits at the top only because its parent is archived, so it comes last. */
function firstPage(pages: readonly HandbookPage[]): HandbookPage | null {
  return pages.find((page) => page.parentId === null && !page.detached) ?? pages.find((page) => page.parentId === null) ?? null
}
