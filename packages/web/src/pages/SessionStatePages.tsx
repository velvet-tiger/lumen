import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { useBrand } from '../brand/brandContext.ts'
import { Button } from '../components/ui/button.tsx'
import { buttonVariants } from '../components/ui/button-variants.ts'

/** A centred card for the screens shown before a signed-in shell exists. */
function StatePanel({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  const brand = useBrand()

  return (
    <main className="flex min-h-full items-center justify-center bg-surface-sunken p-4">
      <div className="w-full max-w-md rounded-lg border border-border bg-surface-raised p-6">
        <p className="text-sm font-semibold tracking-wide text-accent">{brand.name}</p>
        <h1 tabIndex={-1} className="mt-2 text-2xl font-medium text-ink outline-none">
          {title}
        </h1>
        <div className="mt-3 text-ink-muted">{children}</div>
      </div>
    </main>
  )
}

/** Shown while the session loads, and then while the rail sections load. */
export function SessionLoadingPage() {
  const brand = useBrand()

  return (
    <main className="flex min-h-full items-center justify-center p-4">
      <p role="status" className="text-ink-muted">
        Loading {brand.name}…
      </p>
    </main>
  )
}

/** Shown when the session could not be read. */
export function SessionFailedPage({ message, onRetry }: { readonly message: string; readonly onRetry: () => void }) {
  return (
    <StatePanel title="Lumen could not load your session">
      <p role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger">
        {message}
      </p>
      <Button className="mt-4" onClick={onRetry}>
        Try again
      </Button>
    </StatePanel>
  )
}

/** Shown when the rail sections could not be read after sign-in. "Sign out" is the way out when retrying cannot help. */
export function SectionsFailedPage({
  message,
  onRetry,
  onSignOut,
}: {
  readonly message: string
  readonly onRetry: () => void
  readonly onSignOut: () => void
}) {
  const brand = useBrand()

  return (
    <StatePanel title={`${brand.name} could not load its sections`}>
      <p role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger">
        {message}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={onRetry}>Try again</Button>
        <Button variant="secondary" onClick={onSignOut}>
          Sign out
        </Button>
      </div>
    </StatePanel>
  )
}

/**
 * Shown when sign-out failed. The person may still be signed in, so "Try
 * again" signs out again, and "Back to Lumen" returns to the session.
 */
export function SignOutFailedPage({
  message,
  retrying,
  onRetry,
  onCancel,
}: {
  readonly message: string
  /** True while the retry is in flight. Both buttons wait for it. */
  readonly retrying: boolean
  readonly onRetry: () => void
  readonly onCancel: () => void
}) {
  const brand = useBrand()

  return (
    <StatePanel title="Lumen could not sign you out">
      <p>You may still be signed in.</p>
      <p role="alert" className="mt-3 rounded-md bg-danger-soft p-3 text-sm text-danger">
        {message}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={onRetry} disabled={retrying} aria-busy={retrying}>
          {retrying ? 'Signing out…' : 'Try again'}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={retrying}>
          Back to {brand.name}
        </Button>
      </div>
    </StatePanel>
  )
}

/**
 * Shown when nobody is signed in: on first visit, after sign-out, and after a
 * refused sign-in, which `refusal` explains. The button starts Google sign-in.
 */
export function SignInPage({
  signedOut,
  refusal,
  signingIn,
  failure,
  onSignIn,
}: {
  /** True straight after the person signed out, so the page says so. */
  readonly signedOut: boolean
  /** Why the last sign-in was refused, or null. */
  readonly refusal: string | null
  /** True while sign-in is starting. The browser then leaves for Google. */
  readonly signingIn: boolean
  /** Why sign-in could not start, or null. */
  readonly failure: string | null
  readonly onSignIn: () => void
}) {
  const brand = useBrand()

  return (
    <StatePanel title={signedOut ? 'You have signed out' : `Sign in to ${brand.name}`}>
      <p>Use your company Google account. Lumen is open to invited people only.</p>
      {refusal === null ? null : (
        <p role="alert" className="mt-3 rounded-md bg-danger-soft p-3 text-sm text-danger">
          {refusal}
        </p>
      )}
      {failure === null ? null : (
        <p role="alert" className="mt-3 rounded-md bg-danger-soft p-3 text-sm text-danger">
          {failure}
        </p>
      )}
      <Button className="mt-4" onClick={onSignIn} disabled={signingIn} aria-busy={signingIn}>
        {signingIn ? 'Opening Google…' : 'Sign in with Google'}
      </Button>
    </StatePanel>
  )
}

/**
 * Shown to a signed-in person who belongs to no workspace yet. `children`
 * holds their invitations, if any. A platform admin gets a link to the admin
 * screens, where they set up the first workspaces.
 */
export function NoWorkspacesPage({
  onSignOut,
  adminPath,
  children,
}: {
  readonly onSignOut: () => void
  /** Where the admin screens are, for a platform admin. Null for anyone else. */
  readonly adminPath: string | null
  readonly children?: ReactNode
}) {
  return (
    <StatePanel title="You are not in any workspace yet">
      <p>Accept an invitation below, or ask a workspace owner or the platform admin to add you to a workspace.</p>
      {children === undefined ? null : <div className="mt-4 text-ink">{children}</div>}
      <div className="mt-4 flex flex-wrap gap-2">
        {adminPath === null ? null : (
          <Link className={buttonVariants({ variant: 'primary' })} to={adminPath}>
            Open the admin screens
          </Link>
        )}
        <Button variant="secondary" onClick={onSignOut}>
          Sign out
        </Button>
      </div>
    </StatePanel>
  )
}
