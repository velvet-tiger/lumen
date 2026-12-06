import { ChevronDownIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { NavLink } from 'react-router'

import { Separator } from '../components/ui/separator.tsx'
import { cn } from '../lib/cn.ts'
import { SearchBox } from '../search/SearchBox.tsx'
import type { Session, Workspace } from '../session/session.ts'
import { AccountMenu } from './AccountMenu.tsx'
import type { RailGroup, Section } from './sections.ts'
import { isRailGroup, sectionPath, useRail } from './sections.ts'
import { WorkspaceSwitcher } from './WorkspaceSwitcher.tsx'

export type RailProps = {
  readonly session: Session
  readonly workspace: Workspace
  /** Absent on account pages, which belong to the person rather than a section. */
  readonly section?: Section
  readonly onSignOut: () => void
  /** Called after any navigation, so a mobile drawer can close. */
  readonly onNavigate?: (() => void) | undefined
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
        <SearchBox workspaceSlug={workspace.slug} searchSlug={rail.search.slug} className="py-1" {...(onNavigate === undefined ? {} : { onNavigate })} />
      )}
      <nav aria-label={`${workspace.name} sections`} className="min-h-0 flex-1 overflow-y-auto">
        <ul className="flex flex-col">
          {rail.items.map((item) =>
            isRailGroup(item) ? (
              <RailGroupItem key={item.slug} group={item} workspaceSlug={workspace.slug} current={section} onNavigate={onNavigate} />
            ) : (
              <li key={item.slug}>
                <RailLink section={item} workspaceSlug={workspace.slug} onNavigate={onNavigate} />
              </li>
            ),
          )}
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

type RailLinkProps = {
  readonly section: Section
  readonly workspaceSlug: string
  readonly onNavigate: (() => void) | undefined
}

/** One section's link in the rail. The top level and a group's sub-menu both draw it. */
function RailLink({ section, workspaceSlug, onNavigate }: RailLinkProps) {
  return (
    <NavLink
      to={sectionPath(workspaceSlug, section.slug)}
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
          <section.icon className="size-4 shrink-0 text-sidebar-muted" strokeWidth={1.5} aria-hidden="true" />
          {section.label}
        </span>
      )}
    </NavLink>
  )
}

type RailGroupItemProps = {
  readonly group: RailGroup
  readonly workspaceSlug: string
  /** The section the page shows, or undefined on an account page. */
  readonly current: Section | undefined
  readonly onNavigate: (() => void) | undefined
}

/**
 * A group as one rail item: a button that shows or hides its sections. The
 * group opens by itself when the page is one of its sections, so the current
 * page is never hidden. Otherwise the person decides.
 */
function RailGroupItem({ group, workspaceSlug, current, onNavigate }: RailGroupItemProps) {
  const listId = useId()
  const holdsCurrent = current !== undefined && group.sections.some((section) => section.slug === current.slug)
  const [open, setOpen] = useState(holdsCurrent)
  const [heldCurrentBefore, setHeldCurrentBefore] = useState(holdsCurrent)

  // A page that moves into this group opens it. This sets state during render, as React documents for a prop change, so no effect is needed.
  if (holdsCurrent !== heldCurrentBefore) {
    setHeldCurrentBefore(holdsCurrent)

    if (holdsCurrent) {
      setOpen(true)
    }
  }

  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((previous) => !previous)}
        className="group flex min-h-11 w-full items-center rounded-md text-sm text-sidebar-ink focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="flex h-8 w-full items-center justify-between gap-2.5 rounded-md px-3 transition-colors group-hover:bg-sidebar-hover">
          {group.label}
          <ChevronDownIcon
            className={cn('size-4 shrink-0 text-sidebar-muted transition-transform', open && 'rotate-180')}
            strokeWidth={1.5}
            aria-hidden="true"
          />
        </span>
      </button>
      {/* Hidden, not unmounted, so the button's aria-controls always names this list. */}
      <ul id={listId} hidden={!open} className="pl-3">
        {group.sections.map((section) => (
          <li key={section.slug}>
            <RailLink section={section} workspaceSlug={workspaceSlug} onNavigate={onNavigate} />
          </li>
        ))}
      </ul>
    </li>
  )
}
