import type { Logger } from '../logger.ts'
import type { InvitationLookup } from './invitations.ts'
import { decideSignIn, normaliseEmail } from './signInPolicy.ts'
import type { SignInRefusal } from './signInPolicy.ts'

/**
 * Connects the sign-in policy to Better Auth's `user.validateUserInfo` hook.
 *
 * Better Auth calls the hook before it creates an account ("create-user"),
 * before it links a provider to an existing account ("link-account"), and
 * when an existing account signs in with Google again ("sign-in"). On
 * "sign-in" it passes the address Google reports now, not the stored one. So
 * removing a domain from AUTH_ALLOWED_DOMAINS, or deleting an invitation,
 * stops the next sign-in.
 *
 * It does not end sessions that are already open. They last until they
 * expire. Revoking them belongs with the admin screens (LIT-16).
 *
 * Returning `{ error }` refuses. Better Auth then redirects the browser to the
 * error URL with `?error=<code>`, and the sign-in page explains the code.
 */

/** The parts of Better Auth's hook arguments the gate reads. */
export interface SignInGateInput {
  readonly user: { readonly email?: string | undefined; readonly emailVerified?: boolean | undefined }
  readonly source: {
    readonly action: string
    readonly method: string
    readonly oauth?: { readonly providerId: string } | undefined
  }
}

export interface SignInGateRefusal {
  readonly error: SignInRefusal
  readonly errorDescription: string
}

/** Short and safe to show. They reach the browser in the redirect URL. */
const REFUSAL_DESCRIPTIONS: Readonly<Record<SignInRefusal, string>> = {
  provider_not_allowed: 'Lumen accepts Google sign-in only.',
  email_missing: 'Google did not share an email address.',
  email_unverified: 'Google has not verified this email address.',
  domain_not_allowed: 'This Google account is not in an allowed company domain.',
  not_invited: 'This address has not been invited to Lumen.',
}

export interface SignInGateDependencies {
  readonly allowedDomains: readonly string[]
  readonly invitations: InvitationLookup
  readonly logger: Logger
}

export function createSignInGate(dependencies: SignInGateDependencies) {
  const { allowedDomains, invitations, logger } = dependencies

  return async ({ user, source }: SignInGateInput): Promise<SignInGateRefusal | undefined> => {
    const email = user.email === undefined ? null : normaliseEmail(user.email)
    const isInvited = email === null || email.length === 0 ? false : await invitations.isInvited(email)
    const decision = decideSignIn(
      {
        // A non-OAuth method (email and password, say) has no provider id. It
        // is refused as the wrong provider, which is the truth.
        providerId: source.oauth?.providerId ?? source.method,
        email: user.email,
        emailVerified: user.emailVerified === true,
      },
      allowedDomains,
      isInvited,
    )

    if (decision.allowed) {
      return undefined
    }

    // TODO(LIT-13): write refusals to the audit log, not just the log stream.
    logger.warn('auth: sign-in refused', { email, reason: decision.reason, action: source.action })

    return { error: decision.reason, errorDescription: REFUSAL_DESCRIPTIONS[decision.reason] }
  }
}
