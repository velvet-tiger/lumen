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
 * "sign-in" it passes the address and profile Google reports now, not the
 * stored ones. So removing a domain from AUTH_ALLOWED_DOMAINS, or deleting an
 * invitation, stops the next sign-in.
 *
 * Sessions already open are ended too, but not here: `GET /v1/session`
 * re-checks the invitation and domain on every read (services/session.ts).
 *
 * Returning `{ error }` refuses. Better Auth then redirects the browser to the
 * error URL with `?error=<code>`, and the sign-in page explains the code. The
 * wording lives in the web app only, so there is one copy of it.
 */

/** The parts of Better Auth's hook arguments the gate reads. */
export interface SignInGateInput {
  readonly user: { readonly email?: string | undefined; readonly emailVerified?: boolean | undefined }
  readonly source: {
    readonly action: string
    readonly method: string
    readonly oauth?:
      | { readonly providerId: string; readonly profile?: Readonly<Record<string, unknown>> | undefined }
      | undefined
  }
}

export interface SignInGateRefusal {
  readonly error: SignInRefusal
}

export interface SignInGateDependencies {
  readonly allowedDomains: readonly string[]
  readonly invitations: InvitationLookup
  readonly logger: Logger
}

/** Google's `hd` claim from the raw profile, or null. A missing profile fails closed. */
function hostedDomainOf(source: SignInGateInput['source']): string | null {
  const claim = source.oauth?.profile?.['hd']

  return typeof claim === 'string' && claim.length > 0 ? claim : null
}

export function createSignInGate(dependencies: SignInGateDependencies) {
  const { allowedDomains, invitations, logger } = dependencies

  return async ({ user, source }: SignInGateInput): Promise<SignInGateRefusal | undefined> => {
    const email = user.email === undefined ? null : normaliseEmail(user.email)
    const isInvited = email === null || email.length === 0 ? false : await invitations.isInvited(email)
    const hostedDomain = hostedDomainOf(source)
    const decision = decideSignIn(
      {
        // A non-OAuth method (email and password, say) has no provider id. It
        // is refused as the wrong provider, which is the truth.
        providerId: source.oauth?.providerId ?? source.method,
        email: user.email,
        emailVerified: user.emailVerified === true,
        hostedDomain,
      },
      allowedDomains,
      isInvited,
    )

    if (decision.allowed) {
      return undefined
    }

    // TODO(LIT-13): write refusals to the audit log, not just the log stream.
    logger.warn('auth: sign-in refused', { email, hostedDomain, reason: decision.reason, action: source.action })

    return { error: decision.reason }
  }
}
