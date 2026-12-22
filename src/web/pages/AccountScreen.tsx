import type { ReactNode } from 'react'
import { Link, useLocation } from 'react-router'

import { useBrand } from '../brand/brandContext.ts'
import { buttonVariants } from '../components/ui/button-variants.ts'
import { useSignedInSession } from '../session/sessionContext.ts'
import { AppShell } from '../shell/AppShell.tsx'
import { railWorkspaceFor, returnPathFrom } from './statusPageState.ts'

/**
 * The frame for pages that belong to the person, not to a workspace: API keys,
 * invitations, the audit log and the admin screens. They sit in the app shell,
 * with the rail on the workspace the person came from. A person with no
 * workspace has no rail, so the page stands alone with a link back to `/`.
 */
export function AccountScreen({ children }: { readonly children: ReactNode }) {
  const brand = useBrand()
  const { session } = useSignedInSession()
  const { state } = useLocation()
  const workspace = railWorkspaceFor(session.workspaces, returnPathFrom(state))

  if (workspace === undefined) {
    return (
      <main className="mx-auto flex max-w-6xl flex-col gap-4 p-4 sm:p-8">
        {children}
        <div>
          <Link className={buttonVariants({ variant: 'secondary' })} to="/">
            Back to {brand.name}
          </Link>
        </div>
      </main>
    )
  }

  return <AppShell workspace={workspace}>{children}</AppShell>
}
