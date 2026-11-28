import { ActivityIcon, LogOutIcon, ScrollTextIcon } from 'lucide-react'
import { Link, useLocation } from 'react-router'

import { AUDIT_LOG_PATH } from '../audit/auditLog.ts'
import { Avatar, AvatarFallback } from '../components/ui/avatar.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu.tsx'
import { initialsOf } from '../lib/initials.ts'
import { statusPageState } from '../pages/statusPageState.ts'
import type { Account } from '../session/session.ts'

export type AccountMenuProps = {
  readonly account: Account
  /** Platform admins and workspace owners get a link to the audit log. */
  readonly canViewAuditLog: boolean
  readonly onSignOut: () => void
}

/** The signed-in person, with their email, the service status, the audit log if allowed, and sign-out. */
export function AccountMenu({ account, canViewAuditLog, onSignOut }: AccountMenuProps) {
  const { pathname } = useLocation()

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Account menu for ${account.name}`}
        className="flex min-h-12 w-full items-center gap-3 rounded-md px-3 py-2 text-left hover:bg-sidebar-hover focus-visible:outline-2 focus-visible:outline-ring data-[state=open]:bg-sidebar-hover"
      >
        <Avatar aria-hidden="true">
          <AvatarFallback>{initialsOf(account.name)}</AvatarFallback>
        </Avatar>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{account.name}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-60">
        <DropdownMenuLabel className="flex flex-col gap-0.5">
          <span className="text-sm text-ink">{account.name}</span>
          <span className="truncate font-normal">{account.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/status" state={statusPageState(pathname)}>
            <ActivityIcon aria-hidden="true" />
            Service status
          </Link>
        </DropdownMenuItem>
        {canViewAuditLog ? (
          <DropdownMenuItem asChild>
            <Link to={AUDIT_LOG_PATH} state={statusPageState(pathname)}>
              <ScrollTextIcon aria-hidden="true" />
              Audit log
            </Link>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem variant="danger" onSelect={onSignOut}>
          <LogOutIcon aria-hidden="true" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
