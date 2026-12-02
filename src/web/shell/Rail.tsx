import { SearchIcon } from 'lucide-react'
import { Link, NavLink } from 'react-router'

import { Separator } from '../components/ui/separator.tsx'
import { cn } from '../lib/cn.ts'
import type { Session, Workspace } from '../session/session.ts'
import { AccountMenu } from './AccountMenu.tsx'
import type { Section } from './sections.ts'
import { sectionPath, useRail } from './sections.ts'
import { WorkspaceSwitcher } from './WorkspaceSwitcher.tsx'

export type RailProps = {
  readonly session: Session
  readonly workspace: Workspace
  /** Absent on account pages, which belong to the person rather than a section. */
  readonly section?: Section
  readonly onSignOut: () => void
  /** Called after any navigation, so a mobile drawer can close. */
  readonly onNavigate?: () => void
}

/**
 * The left rail's contents: workspace switcher, section links and the account
 * menu. The same component fills the fixed rail on wide screens and the
 * drawer on phones.
 */
export function Rail({ session, workspace, section, onSignOut, onNavigate }: RailProps) {
  const rail = useRail()

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 pb-3">
      <WorkspaceSwitcher
        workspaces={session.workspaces}
        current={workspace}
        {...(section === undefined ? {} : { section })}
        {...(onNavigate === undefined ? {} : { onNavigate })}
      />
      {rail.search === null ? null : (
        <Link
          to={sectionPath(workspace.slug, rail.search.slug)}
          onClick={onNavigate}
          className="group flex min-h-11 items-center rounded-md text-sm text-ink-muted focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span className="flex h-9 w-full items-center gap-2 rounded-md border border-border bg-surface px-3 group-hover:border-border-strong">
            <SearchIcon className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
            Search {workspace.name}
          </span>
        </Link>
      )}
      <nav aria-label={`${workspace.name} sections`} className="min-h-0 flex-1 overflow-y-auto">
        <ul className="flex flex-col">
          {rail.sections.map((item) => (
            <li key={item.slug}>
              <NavLink
                to={sectionPath(workspace.slug, item.slug)}
                onClick={onNavigate}
                // A 44px hit area, with the visible pill drawn 34px tall inside it.
                className="group flex min-h-11 items-center rounded-md text-sm text-sidebar-ink focus-visible:outline-2 focus-visible:outline-ring"
              >
                {({ isActive }) => (
                  <span
                    className={cn(
                      'flex h-8 w-full items-center gap-2.5 rounded-md px-3 transition-colors',
                      'group-hover:bg-sidebar-hover',
                      isActive && 'bg-sidebar-active font-medium group-hover:bg-sidebar-active',
                    )}
                  >
                    <item.icon className="size-4 shrink-0 text-sidebar-muted" strokeWidth={1.5} aria-hidden="true" />
                    {item.label}
                  </span>
                )}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <Separator className="bg-sidebar-border" />
      <AccountMenu
        account={session.account}
        canViewAuditLog={session.canViewAuditLog}
        platformAdmin={session.platformAdmin}
        onSignOut={onSignOut}
      />
    </div>
  )
}
