import { Link } from 'react-router'

import { cn } from '../lib/cn.ts'
import type { Section } from './sections.ts'
import { mainMenuItems, railItemPath, sectionPath, topLevelItemFor, useRail } from './sections.ts'

export type MainMenuProps = {
  readonly workspaceSlug: string
  /** Absent on account pages, where no item is current. */
  readonly section?: Section
  readonly className?: string
}

/**
 * The top menu on wide screens: one link per top-level rail item, except the
 * search and settings sections. A group links to its first section, and its
 * sections show in the sidebar. An item whose link opens the current page is
 * marked as the page. A group holding the current page on another of its
 * sections is marked as current, but not as the page, because its link opens
 * a different one.
 */
export function MainMenu({ workspaceSlug, section, className }: MainMenuProps) {
  const rail = useRail()
  const current = topLevelItemFor(rail, section?.slug)

  return (
    <nav aria-label="Main menu" className={className}>
      {/* Scrolls sideways when an instance has more items than fit. The padding leaves room for the 2px focus ring, which the scroll would otherwise clip. */}
      <ul className="flex items-center gap-1 overflow-x-auto p-0.5">
        {mainMenuItems(rail).map((item) => {
          const target = railItemPath(workspaceSlug, item)
          const isCurrent = current?.slug === item.slug
          const isPage = section !== undefined && target === sectionPath(workspaceSlug, section.slug)

          return (
            <li key={item.slug}>
              <Link
                to={target}
                aria-current={isPage ? 'page' : isCurrent ? 'true' : undefined}
                // A 44px hit area, with the visible pill drawn 32px tall inside it.
                className="group flex min-h-11 items-center rounded-md text-sm text-sidebar-ink focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span
                  className={cn(
                    'flex h-8 items-center rounded-md px-3 transition-colors',
                    'group-hover:bg-sidebar-hover',
                    isCurrent && 'bg-sidebar-active font-medium group-hover:bg-sidebar-active',
                  )}
                >
                  {item.label}
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
