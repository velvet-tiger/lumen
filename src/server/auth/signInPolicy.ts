/**
 * Who may sign in to Lumen (plan §3). Pure: it takes what Google said and
 * whether the address is invited, and returns a decision. The caller looks the
 * invitation up and acts on the decision.
 *
 * Every rule must hold:
 *
 * 1. The identity comes from Google, the only sign-in provider.
 * 2. Google says the address is verified.
 * 3. The address is in one of the allowed Google Workspace domains.
 * 4. The address has an invitation.
 */

/** Machine-readable refusal codes. The sign-in page shows a message for each. */
export const SIGN_IN_REFUSALS = [
  'provider_not_allowed',
  'email_missing',
  'email_unverified',
  'domain_not_allowed',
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

  if (!isInvited) {
    return { allowed: false, reason: 'not_invited' }
  }

  return { allowed: true, email }
}

/**
 * The value for Google's `hd` option. Google takes one domain, or `*` for any
 * Workspace domain. With one allowed domain Google itself enforces it. With
 * several, `*` still refuses personal Google accounts, and `decideSignIn`
 * checks the address against the full list.
 */
export function googleHostedDomain(allowedDomains: readonly string[]): string {
  const [only, ...rest] = allowedDomains

  if (only === undefined) {
    throw new Error('At least one allowed domain is required. config.ts should have refused an empty list.')
  }

  return rest.length === 0 ? only : '*'
}
