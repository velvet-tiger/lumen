import { describe, expect, it } from 'vitest'

import { hasSignInDetails, webAddressSchema } from './webAddress.ts'

describe('a web address', () => {
  it('finds sign-in details as a user and password, or a token alone', () => {
    expect(hasSignInDetails('https://user:pass@example.com')).toBe(true)
    expect(hasSignInDetails('https://ghp_x@github.com/example/app')).toBe(true)
    expect(hasSignInDetails('https://:secret@example.com')).toBe(true)
    expect(hasSignInDetails('https://example.com/a@b')).toBe(false)
    expect(hasSignInDetails('https://example.com/?email=a@example.com')).toBe(false)
    expect(hasSignInDetails('not a url')).toBe(false)
  })

  it('accepts plain http and https addresses up to its length, and nothing else', () => {
    const schema = webAddressSchema(40)

    expect(schema.safeParse('http://example.com').success).toBe(true)
    expect(schema.safeParse('https://example.com/docs').success).toBe(true)
    expect(schema.safeParse(`https://example.com/${'a'.repeat(40)}`).success).toBe(false)
    expect(schema.safeParse('ftp://example.com').success).toBe(false)
    expect(schema.safeParse('https://user:pass@example.com').error?.issues.map((issue) => issue.message)).toEqual(['Leave sign-in details out of the address'])
  })

  it('refuses a backslash, which could hide sign-in details from the check', () => {
    const schema = webAddressSchema(200)

    for (const address of ['https://ghp_x\\@github.com/x', 'https://x-access-token\\:ghp_x@github.com/org/repo', 'https://example.com\\docs']) {
      expect(schema.safeParse(address).error?.issues.map((issue) => issue.message), address).toContain(
        'Use forward slashes only: a web address has no backslash',
      )
    }
  })
})
