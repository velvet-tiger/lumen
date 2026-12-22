import { ChevronRightIcon, PlusIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, useLocation, useParams } from 'react-router'

import { useApiRead } from '../api/useApiRead.ts'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { cn } from '../lib/cn.ts'
import { newRecordPath, recordPath } from '../records/recordSections.ts'
import { statusLabel } from '../records/recordLabels.ts'
import { canWriteIn } from '../records/useRecordType.ts'
import type { Workspace } from '../session/session.ts'
import type { Section } from '../shell/sections.ts'
import { fetchHandbook } from './handbookApi.ts'
import type { HandbookPage } from './handbookApi.ts'
import { useHandbookChanges } from './handbookChangesContext.ts'
import { HANDBOOK_ARRANGE_VIEW, handbookViewPath } from './handbookPaths.ts'
import { ancestorsOf, buildTree } from './treeMoves.ts'
import type { TreeNode } from './treeMoves.ts'

interface HandbookNavProps {
  readonly workspace: Workspace
  readonly section: Section
  /** Called after any navigation, so a mobile drawer can close. */
  readonly onNavigate: (() => void) | undefined
}

/**
 * The handbook's pages in the sidebar, as a tree of titles. The page on
 * screen is marked, and the pages above it are open. Archived pages are left
 * out, and a viewer sees no drafts, as on the Arrange screen. Editors get a
 * New page link; everyone gets a link to the full tree.
 *
 * Reads the tree again after every navigation and every change the main
 * screen reports, keeping the old tree on screen meanwhile.
 */
export function HandbookNav({ workspace, section, onNavigate }: HandbookNavProps) {
  const { recordId } = useParams()
  const location = useLocation()
  const changes = useHandbookChanges()
  const tree = useApiRead((signal) => fetchHandbook(workspace.slug, { tagId: null, includeArchived: false }, signal), `${workspace.slug}:handbook-nav`)
  const writable = canWriteIn(workspace)
  const onArrange = new URLSearchParams(location.search).get('view') === HANDBOOK_ARRANGE_VIEW
  const { reload } = tree
  const version = changes?.version ?? 0
  // The first read happens on mount; only later navigations and changes read again.
  const firstRun = useRef(true)

  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false
      return
    }

    reload()
  }, [location.key, version, reload])

  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between px-3 pt-2 pb-1">
        <p className="text-xs font-medium text-sidebar-muted">Pages</p>
        {writable ? (
          <Link
            to={newRecordPath(workspace.slug, section.slug)}
            onClick={onNavigate}
            aria-label="New handbook page"
            title="New page"
            className="rounded p-0.5 text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-ink focus-visible:outline-2 focus-visible:outline-ring"
          >
            <PlusIcon className="size-4" strokeWidth={1.5} aria-hidden="true" />
          </Link>
        ) : null}
      </div>
      {tree.state.kind !== 'loaded' ? (
        <div className="px-3 text-sm">
          <ReadStatus state={tree.state} what="the pages" />
        </div>
      ) : (
        <PageTree workspace={workspace} section={section} nodes={buildTree(tree.state.value.pages)} openIds={openIdsFor(tree.state.value.pages, recordId)} onNavigate={onNavigate} />
      )}
      {tree.state.kind === 'loaded' && tree.state.value.truncated ? <p className="px-3 pt-1 text-xs text-sidebar-muted">Some pages are missing here.</p> : null}
      <Link
        to={handbookViewPath(workspace.slug, section.slug, HANDBOOK_ARRANGE_VIEW)}
        onClick={onNavigate}
        // NavLink matches the path only, and every view of the section shares it.
        aria-current={onArrange ? 'page' : undefined}
        className="mt-1 flex h-7.5 items-center rounded-md px-3 text-sm text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-ink focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:bg-sidebar-active aria-[current=page]:font-medium aria-[current=page]:text-sidebar-ink"
      >
        {writable ? 'Arrange pages' : 'All pages'}
      </Link>
    </div>
  )
}

/** The pages to open at first: the one on screen and every page above it. */
function openIdsFor(pages: readonly HandbookPage[], currentId: string | undefined): ReadonlySet<string> {
  if (currentId === undefined) {
    return new Set()
  }

  return new Set([currentId, ...ancestorsOf(pages, currentId).map((page) => page.id)])
}

interface PageTreeProps {
  readonly workspace: Workspace
  readonly section: Section
  readonly nodes: readonly TreeNode[]
  readonly openIds: ReadonlySet<string>
  readonly onNavigate: (() => void) | undefined
}

function PageTree({ nodes, ...rest }: PageTreeProps) {
  if (nodes.length === 0) {
    return <p className="px-3 text-sm text-sidebar-muted">No pages yet.</p>
  }

  return (
    <ul aria-label="Handbook contents" className="flex flex-col">
      {nodes.map((node) => (
        <PageItem key={node.page.id} node={node} {...rest} />
      ))}
    </ul>
  )
}

/**
 * One page in the sidebar tree. A page with pages under it has a button that
 * shows or hides them. It starts open when the page on screen sits under it;
 * after that the person decides.
 */
function PageItem({ node, workspace, section, openIds, onNavigate }: Omit<PageTreeProps, 'nodes'> & { readonly node: TreeNode }) {
  const { page, children, depth } = node
  const [toggled, setToggled] = useState<boolean | null>(null)
  const open = toggled ?? openIds.has(page.id)
  const hasChildren = children.length > 0

  return (
    <li>
      {/* Each level steps in by 12px, after the 12px the rail's own rows start at. */}
      <div className="flex items-center" style={{ paddingLeft: `${String(depth * 12)}px` }}>
        {hasChildren ? (
          <button
            type="button"
            aria-expanded={open}
            aria-label={`${open ? 'Hide' : 'Show'} the pages under ${page.title}`}
            onClick={() => setToggled(!open)}
            className="flex size-5 shrink-0 items-center justify-center rounded text-sidebar-muted hover:bg-sidebar-hover focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ChevronRightIcon className={cn('size-3.5 transition-transform', open && 'rotate-90')} strokeWidth={1.5} aria-hidden="true" />
          </button>
        ) : (
          <span className="size-5 shrink-0" aria-hidden="true" />
        )}
        <NavLink
          to={recordPath(workspace.slug, section.slug, page.id)}
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              'flex min-h-7.5 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-sm text-sidebar-ink hover:bg-sidebar-hover focus-visible:outline-2 focus-visible:outline-ring',
              isActive && 'bg-sidebar-active font-medium hover:bg-sidebar-active',
            )
          }
        >
          <span className="min-w-0 truncate">{page.title}</span>
          {page.status === 'published' ? null : <span className="shrink-0 text-xs text-warning">{statusLabel(page.status)}</span>}
        </NavLink>
      </div>
      {hasChildren && open ? (
        <ul className="flex flex-col">
          {children.map((child) => (
            <PageItem key={child.page.id} node={child} workspace={workspace} section={section} openIds={openIds} onNavigate={onNavigate} />
          ))}
        </ul>
      ) : null}
    </li>
  )
}
