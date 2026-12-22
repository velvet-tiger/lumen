/**
 * What to tell a person whose sign-in was refused.
 *
 * Better Auth sends the browser back to `/?error=<code>` when sign-in fails.
 * Lumen's own refusals are SIGN_IN_REFUSALS in
 * `packages/server/src/auth/signInPolicy.ts`, and a test checks each has a message
 * here. The rest come from Better Auth (checked in better-auth 1.7.28).
 *
 * The code arrives in the address, so anyone can put anything there. An
 * unknown code is shown only when it looks like a code; otherwise the page
 * shows the generic message alone.
 */

const MESSAGE_TABLE: Readonly<Record<string, string>> = {
  not_invited: 'This address has not been invited to Lumen. Ask the platform admin for an invitation.',
  domain_not_allowed: 'Sign in with your company Google account. This address is not in an allowed company domain.',
  workspace_not_allowed: "Sign in with your company Google account. This account belongs to another organisation's Google Workspace.",
  email_unverified: 'Google has not verified this email address, so Lumen cannot accept it.',
  email_missing: 'Google did not share an email address, so Lumen cannot tell who you are.',
  provider_not_allowed: 'Lumen accepts Google sign-in only.',
  // Better Auth's Google provider refuses an account with no Workspace
  // domain, such as a personal Gmail account, with this code.
  unable_to_get_user_info: 'Sign in with your company Google account. Personal Google accounts cannot use Lumen.',
  // Better Auth: an account with this address exists, but under a different
  // Google account, so it will not join them.
  account_not_linked:
    'Your Google account has changed since you last signed in, so Lumen cannot match it to your Lumen account. Ask the platform admin to fix it.',
  // Better Auth: our sign-in check failed with an error rather than a refusal.
  validation_failed: 'Lumen could not check your sign-in. Try again in a moment, or tell the platform admin.',
  internal_server_error: 'Something went wrong on the server during sign-in. Try again in a moment, or tell the platform admin.',
  access_denied: 'Sign-in was cancelled at Google.',
  state_mismatch: 'Sign-in took too long or was started in another tab. Try again.',
  state_not_found: 'Sign-in took too long or was started in another tab. Try again.',
}

// A Map, so a code such as `constructor` cannot reach Object's prototype.
const MESSAGES: ReadonlyMap<string, string> = new Map(Object.entries(MESSAGE_TABLE))

/** Every code with its own message. */
export const KNOWN_SIGN_IN_ERROR_CODES: readonly string[] = [...MESSAGES.keys()]

const CODE_PATTERN = /^[a-z0-9_]{1,64}$/u

const GENERIC = 'Sign-in did not finish. Try again, or tell the platform admin.'

/** A message for a sign-in error code, or null when there is no error. */
export function signInErrorMessage(code: string | null): string | null {
  if (code === null || code.length === 0) {
    return null
  }

  const known = MESSAGES.get(code)

  if (known !== undefined) {
    return known
  }

  return CODE_PATTERN.test(code) ? `${GENERIC} (Code: ${code}.)` : GENERIC
}
