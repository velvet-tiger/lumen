import { NavLink } from 'react-router'

import { Separator } from '../components/ui/separator.tsx'
import { cn } from '../lib/cn.ts'
import type { Session, Workspace } from '../session/session.ts'
import { AccountMenu } from './AccountMenu.tsx'
import { PlaceholderSessionBadge } from './PlaceholderSessionBadge.tsx'
import type { Section } from './sections.ts'
import { sectionPath, sections } from './sections.ts'
import { WorkspaceSwitcher } from './WorkspaceSwitcher.tsx'

export type RailProps = {
  readonly session: Session
  readonly workspace: Workspace
  readonly section: Section
  /** Show the placeholder-session warning. Off where another copy is already visible. */
  readonly showPlaceholderBadge: boolean
  readonly onSignOut: () => void
  /** Called after any navigation, so a mobile drawer can close. */
  readonly onNavigate?: () => void
}

/**
 * The left rail's contents: workspace switcher, section links and the account
 * menu. The same component fills the fixed rail on wide screens and the
 * drawer on phones.
 */
export function Rail({ session, workspace, section, showPlaceholderBadge, onSignOut, onNavigate }: RailProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
      <WorkspaceSwitcher
        workspaces={session.workspaces}
        current={workspace}
        section={section}
        {...(onNavigate === undefined ? {} : { onNavigate })}
      />
      <Separator className="bg-sidebar-border" />
      <nav aria-label={`${workspace.name} sections`} className="min-h-0 flex-1 overflow-y-auto">
        <ul className="flex flex-col gap-0.5">
          {sections.map((item) => (
            <li key={item.slug}>
              <NavLink
                to={sectionPath(workspace.slug, item.slug)}
                onClick={onNavigate}
                className={({ isActive }) =>
                  cn(
                    'flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium text-sidebar-muted',
                    'hover:bg-sidebar-hover hover:text-sidebar-ink focus-visible:outline-2 focus-visible:outline-ring',
                    isActive && 'bg-sidebar-active text-sidebar-ink',
                  )
                }
              >
                <item.icon className="size-5 shrink-0" aria-hidden="true" />
                {item.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      {showPlaceholderBadge ? (
        <div className="px-3">
          <PlaceholderSessionBadge />
        </div>
      ) : null}
      <Separator className="bg-sidebar-border" />
      <AccountMenu account={session.account} onSignOut={onSignOut} />
    </div>
  )
}
