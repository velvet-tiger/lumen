import { ChevronsUpDownIcon } from 'lucide-react'
import { useRef } from 'react'
import { useNavigate } from 'react-router'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu.tsx'
import type { Workspace } from '../session/session.ts'
import type { Section } from './sections.ts'
import { sectionPath, useRail } from './sections.ts'

export type WorkspaceSwitcherProps = {
  readonly workspaces: readonly Workspace[]
  readonly current: Workspace
  /** Absent on account pages. Picking a workspace then opens its landing section. */
  readonly section?: Section
  /** Called after a choice, so a mobile drawer can close. */
  readonly onNavigate?: () => void
}

/**
 * Lists the session's workspaces and nothing else. Picking one opens the same
 * section in that workspace. The workspace lives in the URL, so there is no
 * hidden "current workspace" to get out of step.
 */
export function WorkspaceSwitcher({ workspaces, current, section, onNavigate }: WorkspaceSwitcherProps) {
  const navigate = useNavigate()
  const rail = useRail()
  // Set when a workspace is chosen. Radix would otherwise return focus to the
  // trigger, over the new page's heading, which the shell focuses.
  const chose = useRef(false)

  function choose(slug: string): void {
    // On a section, re-choosing the current workspace changes no path, so the
    // shell will not focus a heading. Let Radix return focus to the trigger as
    // usual. On an account page there is no section, so the choice still opens
    // the workspace's landing section.
    if (section !== undefined && slug === current.slug) {
      return
    }

    chose.current = true
    void navigate(sectionPath(slug, section?.slug ?? rail.landing.slug))
    onNavigate?.()
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="group flex min-h-11 w-full items-center rounded-md text-left focus-visible:outline-2 focus-visible:outline-ring">
        <span className="flex h-9 w-full items-center gap-2 rounded-md border border-border-strong bg-surface pr-3 pl-1.5 group-hover:bg-sidebar-hover group-data-[state=open]:bg-sidebar-hover">
          <span
            aria-hidden="true"
            className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-neutral-soft text-xs font-medium text-neutral-ink"
          >
            {current.name.slice(0, 1)}
          </span>
          <span className="sr-only">Workspace</span>
          <span className="min-w-0 flex-1 truncate font-medium">{current.name}</span>
          <ChevronsUpDownIcon className="size-4 shrink-0 text-sidebar-muted" aria-hidden="true" />
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-60"
        onCloseAutoFocus={(event) => {
          if (chose.current) {
            chose.current = false
            event.preventDefault()
          }
        }}
      >
        <DropdownMenuLabel>Switch workspace</DropdownMenuLabel>
        {/* Radix calls onValueChange only when the value changes, so each item selects itself. */}
        <DropdownMenuRadioGroup value={current.slug}>
          {workspaces.map((workspace) => (
            <DropdownMenuRadioItem key={workspace.id} value={workspace.slug} onSelect={() => choose(workspace.slug)}>
              {workspace.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
