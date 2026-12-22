import { z } from 'zod'

export const WEB_ADDRESS_MESSAGE = 'Use a web address that starts with https:// or http://'
export const SIGN_IN_DETAILS_MESSAGE = 'Leave sign-in details out of the address'
export const BACKSLASH_MESSAGE = 'Use forward slashes only: a web address has no backslash'

/**
 * True when the address carries sign-in details before the host, such as
 * `https://user:pass@host` or a token in `https://ghp_x@github.com`. Lumen
 * never holds credentials (AGENTS.md). False for text that is not a URL,
 * which the URL check refuses on its own. Pure.
 */
export function hasSignInDetails(address: string): boolean {
  if (!URL.canParse(address)) {
    return false
  }

  const parsed = new URL(address)

  return parsed.username !== '' || parsed.password !== ''
}

/**
 * An http or https address, up to `maxCharacters`, with no sign-in details
 * and no backslash. The URL parser reads `\` as `/`, so
 * `https://token\@host` has no user to it, while git or curl may read the
 * token as sign-in details. A real web address never needs a backslash.
 * Shared by every type with a web address field.
 */
export function webAddressSchema(maxCharacters: number) {
  return z
    .url({ protocol: /^https?$/u, error: WEB_ADDRESS_MESSAGE })
    .max(maxCharacters)
    .refine((address) => !hasSignInDetails(address), { message: SIGN_IN_DETAILS_MESSAGE })
    .refine((address) => !address.includes('\\'), { message: BACKSLASH_MESSAGE })
}
