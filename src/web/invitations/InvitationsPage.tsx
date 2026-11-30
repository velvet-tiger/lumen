import { AccountScreen } from '../pages/AccountScreen.tsx'
import { ReceivedInvitations } from './ReceivedInvitations.tsx'

export const INVITATIONS_PAGE_PATH = '/invitations'

/** `/invitations`: the person's own invitations, reached from the account menu. */
export function InvitationsPage() {
  return (
    <AccountScreen>
      <div className="flex flex-col gap-6">
        <div>
          {/* Focusable from script only: the shell moves focus here after navigation. */}
          <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
            Invitations
          </h1>
          <p className="mt-2 text-ink-muted">Workspaces you have been invited to. Accept one to join it.</p>
        </div>
        <ReceivedInvitations />
      </div>
    </AccountScreen>
  )
}
