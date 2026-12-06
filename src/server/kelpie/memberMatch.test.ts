import { describe, expect, it } from 'vitest'

import { matchMembers, matchPerson, normaliseEmail } from './memberMatch.ts'

const ALEX = { id: 'person-alex', name: 'Alex Doe', email: 'alex@example.com' }
const BLAIR = { id: 'person-blair', name: 'Blair Roe', email: 'blair@example.com' }
const CASEY = { id: 'person-casey', name: 'Casey Poe', email: 'casey@example.com' }

const ALEX_MEMBER = { id: 'mem_alex', name: 'Alex D', email: 'alex@example.com', role: 'admin' }
const BLAIR_MEMBER = { id: 'mem_blair', name: 'Blair R', email: '  Blair@Example.COM ', role: 'member' }
const OTHER_MEMBER = { id: 'mem_other', name: 'Other', email: 'other@example.com', role: 'member' }
const NO_EMAIL_MEMBER = { id: 'mem_none', name: 'No email', email: null, role: null }

describe('normalising an email for matching', () => {
  it('trims and lower-cases, and reads an empty address as none', () => {
    expect(normaliseEmail('  Alex@Example.COM ')).toBe('alex@example.com')
    expect(normaliseEmail('   ')).toBeNull()
    expect(normaliseEmail(null)).toBeNull()
  })

  it('reads an address with an invisible or control character as none', () => {
    expect(normaliseEmail('alex\u200b@example.com')).toBeNull()
    expect(normaliseEmail('alex@example.com\u0000')).toBeNull()
    expect(normaliseEmail('alex@exa\u202emple.com')).toBeNull()
  })

  it('keeps a long address whole, so a valid address over 200 characters can match', () => {
    const long = `${'a'.repeat(240)}@example.com`

    expect(matchPerson({ email: long }, [{ email: long.toUpperCase() }])).toEqual({ kind: 'matched', member: { email: long.toUpperCase() } })
  })
})

describe('matching Persons to Kelpie members (VEL-561)', () => {
  it('matches by email, ignoring case and spaces', () => {
    const result = matchMembers([ALEX, BLAIR], [ALEX_MEMBER, BLAIR_MEMBER])

    expect(result.matched).toEqual([
      { person: ALEX, member: ALEX_MEMBER },
      { person: BLAIR, member: BLAIR_MEMBER },
    ])
    expect(result.unmatchedPeople).toEqual([])
    expect(result.unmatchedMembers).toEqual([])
    expect(result.ambiguous).toEqual([])
  })

  it('lists Persons and members with no match, and a member with no email as unmatched', () => {
    const result = matchMembers([ALEX, CASEY], [ALEX_MEMBER, OTHER_MEMBER, NO_EMAIL_MEMBER])

    expect(result.matched).toEqual([{ person: ALEX, member: ALEX_MEMBER }])
    expect(result.unmatchedPeople).toEqual([CASEY])
    expect(result.unmatchedMembers).toEqual([OTHER_MEMBER, NO_EMAIL_MEMBER])
  })

  it('matches no one to an email two members share, and lists those members as ambiguous', () => {
    const twin = { id: 'mem_alex_2', name: 'Alex again', email: 'ALEX@example.com', role: 'member' }
    const result = matchMembers([ALEX, BLAIR], [ALEX_MEMBER, BLAIR_MEMBER, twin])

    expect(result.matched).toEqual([{ person: BLAIR, member: BLAIR_MEMBER }])
    expect(result.unmatchedPeople).toEqual([ALEX])
    expect(result.unmatchedMembers).toEqual([])
    expect(result.ambiguous).toEqual([{ email: 'alex@example.com', members: [ALEX_MEMBER, twin] }])
  })

  it('lists an ambiguous email even when no Person has it', () => {
    const one = { id: 'mem_1', name: 'One', email: 'shared@example.com', role: null }
    const two = { id: 'mem_2', name: 'Two', email: 'shared@example.com', role: null }

    expect(matchMembers([], [one, two])).toEqual({ matched: [], unmatchedPeople: [], unmatchedMembers: [], ambiguous: [{ email: 'shared@example.com', members: [one, two] }] })
  })

  it('matches no one to a member whose address hides a character, and leaves the real member matched', () => {
    const hidden = { id: 'mem_hidden', name: 'Hidden', email: 'alex\u200b@example.com', role: null }
    const result = matchMembers([ALEX], [ALEX_MEMBER, hidden])

    expect(result.matched).toEqual([{ person: ALEX, member: ALEX_MEMBER }])
    expect(result.ambiguous).toEqual([])
    expect(result.unmatchedMembers).toEqual([hidden])
  })

  it('never matches a Person with no email', () => {
    expect(matchMembers([{ id: 'person-x', email: null }], [NO_EMAIL_MEMBER]).matched).toEqual([])
  })
})

describe('matching one Person', () => {
  it('finds the one member with the email, ignoring case and spaces', () => {
    expect(matchPerson(BLAIR, [ALEX_MEMBER, BLAIR_MEMBER])).toEqual({ kind: 'matched', member: BLAIR_MEMBER })
  })

  it('answers no_match when no member has the email, or the Person has none', () => {
    expect(matchPerson(CASEY, [ALEX_MEMBER])).toEqual({ kind: 'no_match' })
    expect(matchPerson({ email: null }, [NO_EMAIL_MEMBER])).toEqual({ kind: 'no_match' })
  })

  it('answers ambiguous when two members share the email', () => {
    expect(matchPerson(ALEX, [ALEX_MEMBER, { ...ALEX_MEMBER, id: 'mem_alex_2' }])).toEqual({ kind: 'ambiguous' })
  })
})
