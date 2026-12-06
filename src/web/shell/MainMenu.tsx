import { Link } from 'react-router'

import { cn } from '../lib/cn.ts'
import type { Section } from './sections.ts'
import { mainMenuItems, railItemPath, topLevelItemFor, useRail } from './sections.ts'

export type MainMenuProps = {
  readonly workspaceSlug: string
  /** Absent on account pages, where no item is current. */
  readonly section?: Section
  readonly className?: string
}

/**
 * The top menu on wide screens: one link per top-level rail item, except the
 * search and settings sections. A group links to its first section, and its
 * sections show in the sidebar. An item is current when the page is that
 * section or one of the group's sections.
 */
export function MainMenu({ workspaceSlug, section, className }: MainMenuProps) {
  const rail = useRail()
  const current = topLevelItemFor(rail, section?.slug)

  return (
    <nav aria-label="Main menu" className={className}>
      <ul className="flex items-center gap-1">
        {mainMenuItems(rail).map((item) => {
          const isCurrent = current?.slug === item.slug

          return (
            <li key={item.slug}>
              <Link
                to={railItemPath(workspaceSlug, item)}
                aria-current={isCurrent ? 'page' : undefined}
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
