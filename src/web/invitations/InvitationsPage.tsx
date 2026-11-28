import { Link, useLocation } from 'react-router'

import { buttonVariants } from '../components/ui/button-variants.ts'
import { returnPathFrom } from '../pages/statusPageState.ts'
import { ReceivedInvitations } from './ReceivedInvitations.tsx'

export const INVITATIONS_PAGE_PATH = '/invitations'

/** `/invitations`: the person's own invitations, reached from the account menu. */
export function InvitationsPage() {
  const returnPath = returnPathFrom(useLocation().state)

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 p-4 sm:p-8">
      <div>
        <p className="text-sm font-semibold tracking-wide text-accent">Lumen</p>
        <h1 className="mt-2 text-2xl font-semibold text-ink">Invitations</h1>
        <p className="mt-2 text-ink-muted">Workspaces you have been invited to. Accept one to join it.</p>
      </div>
      <ReceivedInvitations />
      <div>
        <Link className={buttonVariants({ variant: 'secondary' })} to={returnPath}>
          Back to Lumen
        </Link>
      </div>
    </main>
  )
}
