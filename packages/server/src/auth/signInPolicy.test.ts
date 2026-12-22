import { describe, expect, it } from 'vitest'

import {
  decideSignIn,
  emailDomain,
  googleHostedDomain,
  isAllowedDomain,
  normaliseEmail,
  recheckSession,
} from './signInPolicy.ts'
import type { SignInCandidate } from './signInPolicy.ts'

const allowed = ['example.com', 'example.org']

const candidate: SignInCandidate = {
  providerId: 'google',
  email: 'person@example.com',
  emailVerified: true,
  hostedDomain: 'example.com',
}

describe('decideSignIn', () => {
  it('allows a verified, invited Google address in an allowed domain, normalised', () => {
    expect(decideSignIn({ ...candidate, email: '  Person@Example.COM ' }, allowed, true)).toEqual({
      allowed: true,
      email: 'person@example.com',
    })
  })

  it('allows the second of several allowed domains', () => {
    expect(decideSignIn({ ...candidate, email: 'person@example.org' }, allowed, true).allowed).toBe(true)
  })

  it.each([
    ['another provider', { ...candidate, providerId: 'github' }, true, 'provider_not_allowed'],
    ['a non-OAuth method', { ...candidate, providerId: 'email-password' }, true, 'provider_not_allowed'],
    ['no address', { ...candidate, email: undefined }, true, 'email_missing'],
    ['a blank address', { ...candidate, email: '   ' }, true, 'email_missing'],
    ['an unverified address', { ...candidate, emailVerified: false }, true, 'email_unverified'],
    ['a domain not on the list', { ...candidate, email: 'person@example.net' }, true, 'domain_not_allowed'],
    ['a subdomain of an allowed domain', { ...candidate, email: 'person@mail.example.com' }, true, 'domain_not_allowed'],
    ['a domain that only ends like an allowed one', { ...candidate, email: 'person@badexample.com' }, true, 'domain_not_allowed'],
    ['an address with no domain', { ...candidate, email: 'person@' }, true, 'domain_not_allowed'],
    ['an account with no Workspace', { ...candidate, hostedDomain: null }, true, 'workspace_not_allowed'],
    ['a Workspace not on the list', { ...candidate, hostedDomain: 'example.net' }, true, 'workspace_not_allowed'],
    ['an address that is not invited', candidate, false, 'not_invited'],
  ] as const)('refuses %s', (_case, input, isInvited, reason) => {
    expect(decideSignIn(input, allowed, isInvited)).toEqual({ allowed: false, reason })
  })

  it('checks the domain before the invitation, so a stray invitation cannot widen the domains', () => {
    expect(decideSignIn({ ...candidate, email: 'person@example.net' }, allowed, true)).toEqual({
      allowed: false,
      reason: 'domain_not_allowed',
    })
  })
})

describe('decideSignIn and Workspace domains', () => {
  it('accepts an address on one listed domain from a Workspace whose primary domain is another listed one', () => {
    // A secondary domain: the address is @example.org, and Google's hd is the
    // Workspace's primary domain, example.com. Both must be listed.
    const secondary = { ...candidate, email: 'person@example.org', hostedDomain: 'example.com' }

    expect(decideSignIn(secondary, allowed, true).allowed).toBe(true)
  })

  it('compares the hd claim without regard to case', () => {
    expect(decideSignIn({ ...candidate, hostedDomain: 'Example.COM' }, allowed, true).allowed).toBe(true)
  })
})

describe('recheckSession', () => {
  it('lets an invited address in an allowed domain keep its session', () => {
    expect(recheckSession('Person@Example.com', allowed, true)).toEqual({ allowed: true })
  })

  it('ends the session of an address whose domain is no longer allowed', () => {
    expect(recheckSession('person@example.net', allowed, true)).toEqual({ allowed: false, reason: 'domain_not_allowed' })
  })

  it('ends the session of an address that is no longer invited', () => {
    expect(recheckSession('person@example.com', allowed, false)).toEqual({ allowed: false, reason: 'not_invited' })
  })
})

describe('the address helpers', () => {
  it('normalises case and surrounding space', () => {
    expect(normaliseEmail(' A.Person@Example.COM\n')).toBe('a.person@example.com')
  })

  it('takes the domain after the last @', () => {
    expect(emailDomain('"odd@local"@example.com')).toBe('example.com')
    expect(emailDomain('no-at-sign')).toBeNull()
    expect(emailDomain('@example.com')).toBeNull()
  })

  it('matches whole domains only', () => {
    expect(isAllowedDomain('person@example.com', allowed)).toBe(true)
    expect(isAllowedDomain('person@sub.example.com', allowed)).toBe(false)
  })
})

describe('googleHostedDomain', () => {
  it('names the one domain, so Google enforces it too', () => {
    expect(googleHostedDomain(['example.com'])).toBe('example.com')
  })

  it('asks for any Workspace domain when there are several, leaving the list to Lumen', () => {
    expect(googleHostedDomain(allowed)).toBe('*')
  })

  it('throws on an empty list, which config must never produce', () => {
    expect(() => googleHostedDomain([])).toThrow(/At least one allowed domain/u)
  })
})
