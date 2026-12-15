import { ChevronDownIcon } from 'lucide-react'
import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { NavLink } from 'react-router'

import { Separator } from '../components/ui/separator.tsx'
import { cn } from '../lib/cn.ts'
import type { Workspace } from '../session/session.ts'
import type { RailGroup, Section } from './sections.ts'
import { isRailGroup, mainMenuItems, sectionPath, topLevelItemFor, useRail } from './sections.ts'
import { WorkspaceSwitcher } from './WorkspaceSwitcher.tsx'

export type RailProps = {
  /** The session's workspaces, for the switcher. */
  readonly workspaces: readonly Workspace[]
  readonly workspace: Workspace
  /** Absent on account pages, which belong to the person rather than a section. */
  readonly section?: Section
  /** Called after any navigation, so a mobile drawer can close. */
  readonly onNavigate?: (() => void) | undefined
  /** What the current section adds below the menu, such as the handbook's page tree. Given `onNavigate`. */
  readonly extra?: (onNavigate: (() => void) | undefined) => ReactNode
}

/**
 * The sidebar on wide screens, under the top bar: the workspace switcher, the
 * sub-menu of the top menu's current item, and the settings section at the
 * foot. Only a group has a sub-menu. A section may add its own content
 * below, as the handbook adds its page tree. Otherwise a plain section, or an
 * account page, shows the switcher and settings only.
 */
export function SidebarRail({ workspaces, workspace, section, extra }: RailProps) {
  const rail = useRail()
  const current = topLevelItemFor(rail, section?.slug)
  const group = current !== undefined && isRailGroup(current) ? current : undefined

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 pt-3 pb-3">
      <WorkspaceSwitcher workspaces={workspaces} current={workspace} {...(section === undefined ? {} : { section })} />
      <nav aria-label={`${workspace.name} sections`} className="flex min-h-0 flex-1 flex-col gap-2">
        <div className="min-h-0 flex-1 overflow-y-auto">
          {group === undefined ? null : (
            <>
              <p className="px-3 pt-2 pb-1 text-xs font-medium text-sidebar-muted">{group.label}</p>
              <ul className="flex flex-col">
                {group.sections.map((item) => (
                  <li key={item.slug}>
                    <RailLink section={item} workspaceSlug={workspace.slug} onNavigate={undefined} />
                  </li>
                ))}
              </ul>
            </>
          )}
          {extra?.(undefined)}
        </div>
        <Separator className="bg-sidebar-border" />
        <ul className="flex flex-col">
          <li>
            <RailLink section={rail.settings} workspaceSlug={workspace.slug} onNavigate={undefined} />
          </li>
        </ul>
      </nav>
    </div>
  )
}

/**
 * The drawer on narrow screens: the workspace switcher, then every item of the
 * top menu with each group's sections beneath it, then what the current
 * section adds, then the settings section.
 * The search box and account menu stay in the header.
 */
export function DrawerRail({ workspaces, workspace, section, onNavigate, extra }: RailProps) {
  const rail = useRail()

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 pb-3">
      <WorkspaceSwitcher
        workspaces={workspaces}
        current={workspace}
        {...(section === undefined ? {} : { section })}
        {...(onNavigate === undefined ? {} : { onNavigate })}
      />
      <nav aria-label={`${workspace.name} sections`} className="flex min-h-0 flex-1 flex-col gap-2">
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ul className="flex flex-col">
            {mainMenuItems(rail).map((item) =>
              isRailGroup(item) ? (
                <RailGroupItem key={item.slug} group={item} workspaceSlug={workspace.slug} current={section} onNavigate={onNavigate} />
              ) : (
                <li key={item.slug}>
                  <RailLink section={item} workspaceSlug={workspace.slug} onNavigate={onNavigate} />
                </li>
              ),
            )}
          </ul>
          {extra?.(onNavigate)}
        </div>
        <Separator className="bg-sidebar-border" />
        <ul className="flex flex-col">
          <li>
            <RailLink section={rail.settings} workspaceSlug={workspace.slug} onNavigate={onNavigate} />
          </li>
        </ul>
      </nav>
    </div>
  )
}

type RailLinkProps = {
  readonly section: Section
  readonly workspaceSlug: string
  readonly onNavigate: (() => void) | undefined
}

/** One section's link in the sidebar or the drawer. */
function RailLink({ section, workspaceSlug, onNavigate }: RailLinkProps) {
  return (
    <NavLink
      to={sectionPath(workspaceSlug, section.slug)}
      onClick={onNavigate}
      // A compact 30px row, in step with Kelpie's sidebar.
      className="group flex items-center rounded-md text-sm text-sidebar-ink focus-visible:outline-2 focus-visible:outline-ring"
    >
      {({ isActive }) => (
        <span
          className={cn(
            'flex h-7.5 w-full items-center gap-2.5 rounded-md px-3 transition-colors',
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
 * A group as one drawer item: a button that shows or hides its sections. The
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
        className="group flex w-full items-center rounded-md text-sm text-sidebar-ink focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="flex h-7.5 w-full items-center justify-between gap-2.5 rounded-md px-3 transition-colors group-hover:bg-sidebar-hover">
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
