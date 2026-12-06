import { hasInvisibleCharacter } from '../records/textRules.ts'

/**
 * Matching Lumen Persons to Kelpie members by work email (VEL-561,
 * docs/architecture/kelpie-api.md §7). Pure: nothing here reads or stores.
 *
 * Two addresses match when they are the same after trimming and lower-casing.
 * Matching uses the address as Kelpie sent it, never a copy cleaned for
 * display. An address holding an invisible or control character counts as no
 * address, so a hidden character can neither make a match nor spoil one.
 * Kelpie has no email filter on its members list, so Lumen reads the whole
 * list and matches here. A match is computed on every read and never stored
 * (ADR-0027's pattern).
 *
 * An email two or more members share is ambiguous. Lumen cannot tell which
 * member is the Person, so it matches none of them, and the Person with that
 * email is left unmatched. A member with no email can never match.
 */

/** What matching needs of a Person. Callers may pass more fields; they come back unchanged. */
export interface MatchablePerson {
  readonly email: string | null
}

/** What matching needs of a Kelpie member. Callers may pass more fields; they come back unchanged. */
export interface MatchableMember {
  readonly email: string | null
}

/** The members that share one email, so none of them matches. */
export interface AmbiguousEmail<Member> {
  /** The shared email, trimmed and in lower case. */
  readonly email: string
  readonly members: readonly Member[]
}

export interface MemberMatches<Person, Member> {
  readonly matched: readonly { readonly person: Person; readonly member: Member }[]
  /** Persons no member matches, including those whose email is ambiguous. In the order given. */
  readonly unmatchedPeople: readonly Person[]
  /** Members with no email, or one no Person has. Members in an ambiguous group are not here. In the order given. */
  readonly unmatchedMembers: readonly Member[]
  /** In the order each shared email first appears among the members. */
  readonly ambiguous: readonly AmbiguousEmail<Member>[]
}

/** What one Person's match found. */
export type PersonMemberMatch<Member> =
  | { readonly kind: 'matched'; readonly member: Member }
  | { readonly kind: 'ambiguous' }
  | { readonly kind: 'no_match' }

/** An address as matching compares it: trimmed and in lower case. Null for none, an empty one, or one with an invisible or control character. */
export function normaliseEmail(email: string | null): string | null {
  const normal = email?.trim().toLowerCase() ?? ''

  return normal === '' || hasInvisibleCharacter(normal) ? null : normal
}

/** The members under each normalised email, in the order the members came. Members with no email are left out. */
function membersByEmail<Member extends MatchableMember>(members: readonly Member[]): ReadonlyMap<string, readonly Member[]> {
  const byEmail = new Map<string, Member[]>()

  for (const member of members) {
    const email = normaliseEmail(member.email)

    if (email !== null) {
      byEmail.set(email, [...(byEmail.get(email) ?? []), member])
    }
  }

  return byEmail
}

/**
 * Matches every Person against every member. Each Person's email is unique
 * in Lumen (a unique index), so at most one Person claims a member.
 */
export function matchMembers<Person extends MatchablePerson, Member extends MatchableMember>(
  people: readonly Person[],
  members: readonly Member[],
): MemberMatches<Person, Member> {
  const byEmail = membersByEmail(members)
  const matched: { readonly person: Person; readonly member: Member }[] = []
  const unmatchedPeople: Person[] = []
  const claimed = new Set<string>()

  for (const person of people) {
    const email = normaliseEmail(person.email)
    const candidates = email === null ? [] : (byEmail.get(email) ?? [])
    const [member] = candidates

    if (email !== null && member !== undefined && candidates.length === 1) {
      matched.push({ person, member })
      claimed.add(email)
    } else {
      unmatchedPeople.push(person)
    }
  }

  const ambiguous = [...byEmail].filter(([, shared]) => shared.length > 1).map(([email, shared]) => ({ email, members: shared }))
  const unmatchedMembers = members.filter((member) => {
    const email = normaliseEmail(member.email)

    return email === null || (!claimed.has(email) && byEmail.get(email)?.length === 1)
  })

  return { matched, unmatchedPeople, unmatchedMembers, ambiguous }
}

/** One Person's match among the members. */
export function matchPerson<Member extends MatchableMember>(person: MatchablePerson, members: readonly Member[]): PersonMemberMatch<Member> {
  const email = normaliseEmail(person.email)

  if (email === null) {
    return { kind: 'no_match' }
  }

  const candidates = members.filter((member) => normaliseEmail(member.email) === email)
  const [member] = candidates

  if (member === undefined) {
    return { kind: 'no_match' }
  }

  return candidates.length === 1 ? { kind: 'matched', member } : { kind: 'ambiguous' }
}
