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
import { sectionPath } from './sections.ts'

export type WorkspaceSwitcherProps = {
  readonly workspaces: readonly Workspace[]
  readonly current: Workspace
  readonly section: Section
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
  // Set when a workspace is chosen. Radix would otherwise return focus to the
  // trigger, over the new page's heading, which the shell focuses.
  const chose = useRef(false)

  function choose(slug: string): void {
    // Re-choosing the current workspace changes no path, so the shell will not
    // focus a heading. Let Radix return focus to the trigger as usual.
    if (slug === current.slug) {
      return
    }

    chose.current = true
    void navigate(sectionPath(slug, section.slug))
    onNavigate?.()
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex min-h-12 w-full items-center gap-3 rounded-md px-3 py-2 text-left hover:bg-sidebar-hover focus-visible:outline-2 focus-visible:outline-ring data-[state=open]:bg-sidebar-hover">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-xs text-sidebar-muted">Workspace</span>
          <span className="truncate font-semibold">{current.name}</span>
        </span>
        <ChevronsUpDownIcon className="size-4 shrink-0 text-sidebar-muted" aria-hidden="true" />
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
        <DropdownMenuRadioGroup value={current.slug} onValueChange={choose}>
          {workspaces.map((workspace) => (
            <DropdownMenuRadioItem key={workspace.id} value={workspace.slug}>
              {workspace.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
