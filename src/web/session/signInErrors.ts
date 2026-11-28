/**
 * What to tell a person whose sign-in was refused.
 *
 * Better Auth sends the browser back to `/?error=<code>` when sign-in fails.
 * Lumen's own refusals are the codes in `src/server/auth/signInPolicy.ts`. The
 * rest come from Better Auth (checked in better-auth 1.7.28). Any other code
 * gets the generic message, with the code shown so it can be reported.
 */

const MESSAGES: Readonly<Record<string, string>> = {
  not_invited: 'This address has not been invited to Lumen. Ask the platform admin for an invitation.',
  domain_not_allowed: 'Sign in with your company Google account. This account is not in an allowed company domain.',
  email_unverified: 'Google has not verified this email address, so Lumen cannot accept it.',
  email_missing: 'Google did not share an email address, so Lumen cannot tell who you are.',
  provider_not_allowed: 'Lumen accepts Google sign-in only.',
  // Better Auth's Google provider refuses an account with no Workspace
  // domain, such as a personal Gmail account, with this code.
  unable_to_get_user_info: 'Sign in with your company Google account. Personal Google accounts cannot use Lumen.',
  access_denied: 'Sign-in was cancelled at Google.',
  state_mismatch: 'Sign-in took too long or was started in another tab. Try again.',
  state_not_found: 'Sign-in took too long or was started in another tab. Try again.',
}

/** A message for a sign-in error code, or null when there is no error. */
export function signInErrorMessage(code: string | null): string | null {
  if (code === null || code.length === 0) {
    return null
  }

  return MESSAGES[code] ?? `Sign-in did not finish (${code}). Try again, or tell the platform admin.`
}
