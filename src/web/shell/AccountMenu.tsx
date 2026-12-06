import { ActivityIcon, KeyRoundIcon, LogOutIcon, MailIcon, PlugIcon, ScrollTextIcon, ShieldIcon } from 'lucide-react'
import { useRef } from 'react'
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
import { CONNECTED_APPS_PAGE_PATH } from '../connect/connectPaths.ts'
import { API_KEYS_PAGE_PATH } from '../keys/apiKeysPaths.ts'
import { INVITATIONS_PAGE_PATH } from '../invitations/invitationsPaths.ts'
import { cn } from '../lib/cn.ts'
import { initialsOf } from '../lib/initials.ts'
import { carriedFromState } from '../pages/statusPageState.ts'
import type { Account } from '../session/session.ts'

export type AccountMenuProps = {
  readonly account: Account
  /** Platform admins and workspace owners get a link to the audit log. */
  readonly canViewAuditLog: boolean
  /** Platform admins get a link to the admin screens. */
  readonly platformAdmin: boolean
  readonly onSignOut: () => void
  /**
   * Where the menu opens from its trigger. `top` suits a trigger at the foot of
   * a column: a full-width row. `bottom` suits a trigger in a top bar: a
   * compact one that shows only the avatar on narrow screens.
   */
  readonly side: AccountMenuSide
}

export type AccountMenuSide = 'top' | 'bottom'

/** The trigger's look and the menu's alignment for each side. */
const placements: Readonly<Record<AccountMenuSide, { readonly trigger: string; readonly name: string; readonly align: 'start' | 'end' }>> = {
  top: { trigger: 'w-full rounded-lg px-2', name: 'min-w-0 flex-1', align: 'start' },
  bottom: { trigger: 'shrink-0 rounded-md px-1.5 min-[68.75rem]:px-2', name: 'hidden max-w-40 min-[68.75rem]:inline', align: 'end' },
}

/**
 * The signed-in person, with their email, their invitations, their API keys,
 * the service status, the audit log and admin screens if allowed, and sign-out.
 */
export function AccountMenu({ account, canViewAuditLog, platformAdmin, onSignOut, side }: AccountMenuProps) {
  const placement = placements[side]
  const { pathname, state } = useLocation()
  // Each link carries the workspace the rail shows, so the next account page keeps it.
  const linkState = carriedFromState(pathname, state)
  // Radix would return focus to this trigger once the menu closes, which would
  // take it from the new page's heading. A link to another page sets this. A
  // link to the current page is a replace with no navigation, so no heading
  // moves, and the return to the trigger is what the person should get.
  const followed = useRef(false)
  const followLink = (target: string) => (): void => {
    followed.current = target !== pathname
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Account menu for ${account.name}`}
        className={cn(
          'flex min-h-11 items-center gap-2.5 text-left hover:bg-sidebar-hover focus-visible:outline-2 focus-visible:outline-ring data-[state=open]:bg-sidebar-hover',
          placement.trigger,
        )}
      >
        <Avatar aria-hidden="true" className="size-7">
          <AvatarFallback>{initialsOf(account.name)}</AvatarFallback>
        </Avatar>
        <span className={cn('truncate text-sm font-medium', placement.name)}>{account.name}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side={side}
        align={placement.align}
        className="w-60"
        onCloseAutoFocus={(event) => {
          if (followed.current) {
            followed.current = false
            event.preventDefault()
          }
        }}
      >
        <DropdownMenuLabel className="flex flex-col gap-0.5">
          <span className="text-sm text-ink">{account.name}</span>
          <span className="truncate font-normal">{account.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild onSelect={followLink(INVITATIONS_PAGE_PATH)}>
          <Link to={INVITATIONS_PAGE_PATH} state={linkState}>
            <MailIcon aria-hidden="true" />
            Your invitations
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild onSelect={followLink(API_KEYS_PAGE_PATH)}>
          <Link to={API_KEYS_PAGE_PATH} state={linkState}>
            <KeyRoundIcon aria-hidden="true" />
            API keys
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild onSelect={followLink(CONNECTED_APPS_PAGE_PATH)}>
          <Link to={CONNECTED_APPS_PAGE_PATH} state={linkState}>
            <PlugIcon aria-hidden="true" />
            Connected apps
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild onSelect={followLink('/status')}>
          <Link to="/status" state={linkState}>
            <ActivityIcon aria-hidden="true" />
            Service status
          </Link>
        </DropdownMenuItem>
        {canViewAuditLog ? (
          <DropdownMenuItem asChild onSelect={followLink(AUDIT_LOG_PATH)}>
            <Link to={AUDIT_LOG_PATH} state={linkState}>
              <ScrollTextIcon aria-hidden="true" />
              Audit log
            </Link>
          </DropdownMenuItem>
        ) : null}
        {platformAdmin ? (
          <DropdownMenuItem asChild onSelect={followLink(ADMIN_PAGE_PATH)}>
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
