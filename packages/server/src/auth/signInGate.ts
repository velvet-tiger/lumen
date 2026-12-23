import type { AuditEntry } from '../audit/events.ts'
import type { Logger } from '../logger.ts'
import type { BootstrapOpening } from './bootstrapAdmin.ts'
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
  /** Writes one audit entry. A refused sign-in changes nothing else, so it is a write of its own. */
  readonly recordAudit: (entry: AuditEntry) => Promise<void>
  /** The client IP of the request, read as Better Auth reads it for a session. */
  readonly clientIpOf: (headers: Headers) => string | null
  /**
   * BOOTSTRAP_ADMIN_EMAIL: the address, normalised, and the step
   * that invites it while no platform admin has ever been granted. Null when
   * the setting is off.
   */
  readonly bootstrap: { readonly email: string; readonly open: (email: string) => Promise<BootstrapOpening> } | null
}

/**
 * The parts of Better Auth's endpoint context the gate reads. Better Auth
 * 1.7.28 passes the context as the hook's second argument
 * (`utils/validate-user-info.mjs`: `validate(data, ctx)`).
 */
export interface SignInGateContext {
  readonly headers?: Headers | undefined
  readonly request?: Request | undefined
}

/** Google's `hd` claim from the raw profile, or null. A missing profile fails closed. */
function hostedDomainOf(source: SignInGateInput['source']): string | null {
  const claim = source.oauth?.profile?.['hd']

  return typeof claim === 'string' && claim.length > 0 ? claim : null
}

export function createSignInGate(dependencies: SignInGateDependencies) {
  const { allowedDomains, invitations, logger, recordAudit, clientIpOf, bootstrap } = dependencies

  return async ({ user, source }: SignInGateInput, context?: SignInGateContext): Promise<SignInGateRefusal | undefined> => {
    const email = user.email === undefined ? null : normaliseEmail(user.email)
    const hostedDomain = hostedDomainOf(source)
    const attempt = {
      // A non-OAuth method (email and password, say) has no provider id. It
      // is refused as the wrong provider, which is the truth.
      providerId: source.oauth?.providerId ?? source.method,
      email: user.email,
      emailVerified: user.emailVerified === true,
      hostedDomain,
    }

    // The bootstrap address is invited only when the sign-in passes every
    // other rule, so an unverified or wrong-domain identity writes nothing.
    if (bootstrap !== null && email === bootstrap.email && decideSignIn(attempt, allowedDomains, true).allowed) {
      const opening = await bootstrap.open(email)
      // The log stream gets no address. `closed` is the usual answer once Lumen has an admin.
      logger.info('auth: BOOTSTRAP_ADMIN_EMAIL checked at sign-in', { result: opening })
    }

    const isInvited = email === null || email.length === 0 ? false : await invitations.isInvited(email)
    const decision = decideSignIn(attempt, allowedDomains, isInvited)

    if (decision.allowed) {
      return undefined
    }

    // The same headers Better Auth reads a session's IP from. Until trusted
    // proxies are configured, the IP is whatever the client claims. The audit log keeps the address
    // tried; the log stream does not.
    const headers = context?.headers ?? context?.request?.headers
    await recordAudit({
      action: 'auth.sign_in_refused',
      actor: { kind: 'anonymous', email: email === null || email.length === 0 ? null : email },
      surface: 'ui',
      workspaceId: null,
      targetId: null,
      details: { reason: decision.reason, hostedDomain, action: source.action },
      ipAddress: headers === undefined ? null : clientIpOf(headers),
    })
    logger.warn('auth: sign-in refused', { hostedDomain, reason: decision.reason, action: source.action })

    return { error: decision.reason }
  }
}
