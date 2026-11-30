import { ActivityIcon, KeyRoundIcon, LogOutIcon, MailIcon, ScrollTextIcon, ShieldIcon } from 'lucide-react'
import { Link, useLocation } from 'react-router'

import { ADMIN_PAGE_PATH } from '../admin/adminPaths.ts'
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
import { API_KEYS_PAGE_PATH } from '../keys/ApiKeysPage.tsx'
import { INVITATIONS_PAGE_PATH } from '../invitations/InvitationsPage.tsx'
import { initialsOf } from '../lib/initials.ts'
import { carriedStatusPageState } from '../pages/statusPageState.ts'
import type { Account } from '../session/session.ts'

export type AccountMenuProps = {
  readonly account: Account
  /** Platform admins and workspace owners get a link to the audit log. */
  readonly canViewAuditLog: boolean
  /** Platform admins get a link to the admin screens. */
  readonly platformAdmin: boolean
  readonly onSignOut: () => void
}

/**
 * The signed-in person, with their email, their invitations, their API keys,
 * the service status, the audit log and admin screens if allowed, and sign-out.
 */
export function AccountMenu({ account, canViewAuditLog, platformAdmin, onSignOut }: AccountMenuProps) {
  const { pathname, state } = useLocation()
  // Each link carries the workspace the rail shows, so the next account page keeps it.
  const linkState = carriedStatusPageState(pathname, state)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Account menu for ${account.name}`}
        className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2 text-left hover:bg-sidebar-hover focus-visible:outline-2 focus-visible:outline-ring data-[state=open]:bg-sidebar-hover"
      >
        <Avatar aria-hidden="true" className="size-7">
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
          <Link to={INVITATIONS_PAGE_PATH} state={linkState}>
            <MailIcon aria-hidden="true" />
            Your invitations
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to={API_KEYS_PAGE_PATH} state={linkState}>
            <KeyRoundIcon aria-hidden="true" />
            API keys
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to="/status" state={linkState}>
            <ActivityIcon aria-hidden="true" />
            Service status
          </Link>
        </DropdownMenuItem>
        {canViewAuditLog ? (
          <DropdownMenuItem asChild>
            <Link to={AUDIT_LOG_PATH} state={linkState}>
              <ScrollTextIcon aria-hidden="true" />
              Audit log
            </Link>
          </DropdownMenuItem>
        ) : null}
        {platformAdmin ? (
          <DropdownMenuItem asChild>
            <Link to={ADMIN_PAGE_PATH} state={linkState}>
              <ShieldIcon aria-hidden="true" />
              Admin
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
