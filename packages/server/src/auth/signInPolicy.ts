/**
 * Who may sign in to Lumen (plan §3). Pure: it takes what Google said and
 * whether the address is invited, and returns a decision. The caller looks the
 * invitation up and acts on the decision.
 *
 * Every rule must hold:
 *
 * 1. The identity comes from Google, the only sign-in provider.
 * 2. Google says the address is verified.
 * 3. The address is in one of the allowed domains.
 * 4. The account belongs to an allowed Google Workspace: Google's `hd`
 *    claim is in the allowed domains. `hd` is always the Workspace's primary
 *    domain, even for an address on a secondary domain, so the allowed list
 *    must hold each Workspace's primary domain.
 * 5. The address has an invitation.
 *
 * The web app shows a message for each refusal code, in
 * `packages/web/src/session/signInErrors.ts`. A test checks the two lists match.
 */

/** Machine-readable refusal codes. The sign-in page shows a message for each. */
export const SIGN_IN_REFUSALS = [
  'provider_not_allowed',
  'email_missing',
  'email_unverified',
  'domain_not_allowed',
  'workspace_not_allowed',
  'not_invited',
] as const

export type SignInRefusal = (typeof SIGN_IN_REFUSALS)[number]

export type SignInDecision =
  | { readonly allowed: true; readonly email: string }
  | { readonly allowed: false; readonly reason: SignInRefusal }

/** What the identity provider told us about the person signing in. */
export interface SignInCandidate {
  readonly providerId: string
  readonly email: string | undefined
  readonly emailVerified: boolean
  /** Google's `hd` claim: the account's Workspace primary domain. Null when absent. */
  readonly hostedDomain: string | null
}

/** The only provider Lumen accepts. */
export const GOOGLE_PROVIDER_ID = 'google'

/**
 * Lowercases and trims an address, so `Person@Example.com ` and
 * `person@example.com` are one invitation and one account.
 */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase()
}

/** The part after the last `@`, or null if there is no domain. Expects a normalised address. */
export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf('@')

  if (at <= 0 || at === email.length - 1) {
    return null
  }

  return email.slice(at + 1)
}

/** Whether a normalised address belongs to one of the allowed domains. Subdomains do not count. */
export function isAllowedDomain(email: string, allowedDomains: readonly string[]): boolean {
  const domain = emailDomain(email)

  return domain !== null && allowedDomains.includes(domain)
}

/**
 * Decides one sign-in. `isInvited` must be the invitation lookup for
 * `normaliseEmail(candidate.email)`.
 */
export function decideSignIn(
  candidate: SignInCandidate,
  allowedDomains: readonly string[],
  isInvited: boolean,
): SignInDecision {
  if (candidate.providerId !== GOOGLE_PROVIDER_ID) {
    return { allowed: false, reason: 'provider_not_allowed' }
  }

  if (candidate.email === undefined || candidate.email.trim().length === 0) {
    return { allowed: false, reason: 'email_missing' }
  }

  if (!candidate.emailVerified) {
    return { allowed: false, reason: 'email_unverified' }
  }

  const email = normaliseEmail(candidate.email)

  if (!isAllowedDomain(email, allowedDomains)) {
    return { allowed: false, reason: 'domain_not_allowed' }
  }

  if (candidate.hostedDomain === null || !allowedDomains.includes(candidate.hostedDomain.toLowerCase())) {
    return { allowed: false, reason: 'workspace_not_allowed' }
  }

  if (!isInvited) {
    return { allowed: false, reason: 'not_invited' }
  }

  return { allowed: true, email }
}

export type SessionRecheck =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: 'domain_not_allowed' | 'not_invited' }

/**
 * Whether an open session may continue. Run on every session read, so
 * deleting an invitation or removing a domain ends sessions already open, not
 * just the next sign-in. The Google-only rules held when the session started
 * and cannot change since. The Workspace domain is not stored, so the address
 * domain stands for it here.
 */
export function recheckSession(
  email: string,
  allowedDomains: readonly string[],
  isInvited: boolean,
): SessionRecheck {
  if (!isAllowedDomain(normaliseEmail(email), allowedDomains)) {
    return { allowed: false, reason: 'domain_not_allowed' }
  }

  return isInvited ? { allowed: true } : { allowed: false, reason: 'not_invited' }
}

/**
 * The value for Google's `hd` option. Google takes one domain, or `*` for any
 * Workspace domain. Better Auth sends it to Google as a hint, and also
 * refuses a token whose `hd` claim does not match it.
 *
 * With one allowed domain, that domain must be the Workspace's primary
 * domain, because `hd` always is. So sending it costs nothing, and Google's
 * account chooser then offers only that Workspace's accounts. With several,
 * `*` still refuses personal Google accounts, and `decideSignIn` checks the
 * claim against the full list.
 */
export function googleHostedDomain(allowedDomains: readonly string[]): string {
  const [only, ...rest] = allowedDomains

  if (only === undefined) {
    throw new Error('At least one allowed domain is required. config.ts should have refused an empty list.')
  }

  return rest.length === 0 ? only : '*'
}
