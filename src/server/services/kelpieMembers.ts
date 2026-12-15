import { and, asc, eq, sql } from 'drizzle-orm'

import type { Caller } from '../actor.ts'
import { SecretOpenError } from '../crypto/secretCipher.ts'
import type { SecretCipher } from '../crypto/secretCipher.ts'
import type { Database } from '../db/connection.ts'
import { listActivePersonsForMatching } from '../db/personReads.ts'
import { kelpieConnection, record, workspace } from '../db/schema/index.ts'
import { findReachableWorkspace, loadWorkspaceScope, withinScope } from '../db/workspaceScope.ts'
import type { ScopedWorkspace, WorkspaceScope } from '../db/workspaceScope.ts'
import { cleanName } from '../externalRefs/kelpieProvider.ts'
import { EXTERNAL_REF_DISPLAY_NAME_MAX_CHARACTERS, truncateText } from '../externalRefs/provider.ts'
import { KELPIE_FAILURE_MESSAGES } from '../kelpie/kelpieClient.ts'
import type { KelpieClient, KelpieMember } from '../kelpie/kelpieClient.ts'
import { matchMembers, matchPerson } from '../kelpie/memberMatch.ts'
import type { PersonMemberMatch } from '../kelpie/memberMatch.ts'
import { createTimedCache } from '../kelpie/timedCache.ts'
import type { TimedCache } from '../kelpie/timedCache.ts'
import type { Logger } from '../logger.ts'
import { editorOnlyStatusesOf, PERSON_RECORD_TYPE } from '../records/recordTypes.ts'
import type { RecordTypeRegistry } from '../records/recordTypes.ts'
import { isStorableId } from '../records/textRules.ts'

/**
 * Lumen Persons matched to Kelpie users (VEL-561, docs/architecture/kelpie-api.md §7).
 *
 * A Person matches a member of a connected Kelpie workspace by work email,
 * ignoring case and spaces (`kelpie/memberMatch.ts`). The match is worked out
 * on every read. Nothing is stored, as for contacts (ADR-0027). Each
 * connection's members list is held in memory for one minute, and a failed
 * read for 15 seconds. Reads of one connection that start together share one
 * call to Kelpie. So a slow or limited Kelpie costs one call per connection
 * at a time, however many Person pages open. Matching uses the addresses as
 * Kelpie sent them. Only the copies shown are cleaned.
 *
 * A Person's matches follow the Person page's access: the usual scope of the
 * Person's own workspace. A Person matches members of their own workspace's
 * Kelpie connection only (ADR-0031). A connection in another workspace is
 * never read for them. The match is shown only to owners of the Person's
 * workspace, who may read the whole members list anyway. Any other reader
 * gets no matches, so an editor cannot write a Person with a guessed address
 * and learn who is in Kelpie.
 *
 * The unmatched list is for a workspace's owners. It covers that workspace's
 * current Persons, named by id and name only, as the owner-candidate list
 * does. Their emails never leave this service. Kelpie members are shown with name, email and role, because
 * the owner reads them in Kelpie anyway.
 *
 * A connection that cannot be read answers an unavailable state with a reason,
 * never an error. So one failing Kelpie never fails a Person's page.
 */

export type KelpieMemberRefusal = 'not_found' | 'forbidden'

export type KelpieMemberOutcome<Value> = { readonly kind: 'ok'; readonly value: Value } | { readonly kind: 'refused'; readonly refusal: KelpieMemberRefusal }

/** Why a connection's members cannot be read now. `reason` is a code; `message` is for people. */
export interface KelpieMembersUnavailable {
  readonly kind: 'unavailable'
  readonly reason: string
  readonly message: string
}

/** A Kelpie member as Lumen shows them. */
export interface KelpieMemberView {
  readonly name: string
  readonly email: string | null
  readonly role: string | null
}

/** One connection's answer about one Person. */
export type PersonKelpieMatchState =
  | { readonly kind: 'matched'; readonly member: { readonly name: string; readonly role: string | null } }
  | { readonly kind: 'no_match' }
  | { readonly kind: 'ambiguous' }
  | KelpieMembersUnavailable

/** A Person's match in one Lumen workspace's Kelpie connection. */
export interface PersonKelpieMatch {
  readonly workspace: { readonly slug: string; readonly name: string }
  /** The Kelpie workspace's name, from the connection's last working check. Null until one has worked. */
  readonly kelpieWorkspaceName: string | null
  readonly match: PersonKelpieMatchState
}

/** What an owner sees about the people with no Kelpie match. */
export type UnmatchedMembersView =
  | { readonly kind: 'not_connected' }
  | KelpieMembersUnavailable
  | {
      readonly kind: 'read'
      readonly kelpieWorkspaceName: string | null
      /** Current Persons no member matches, by id and name only. Ordered by name. */
      readonly people: readonly { readonly id: string; readonly name: string }[]
      /** Members with no email, or one no current Person has. */
      readonly members: readonly KelpieMemberView[]
      /** Members that share an email, so none of them matches. */
      readonly ambiguous: readonly { readonly email: string; readonly members: readonly KelpieMemberView[] }[]
    }

export interface KelpieMemberService {
  /** The Person's match in their own workspace's Kelpie connection, if it has one, for an owner of that workspace; empty for anyone else. Refuses as the Person page does. */
  readonly matchesForPerson: (caller: Caller, personId: string) => Promise<KelpieMemberOutcome<readonly PersonKelpieMatch[]>>
  /** The current Persons and Kelpie members with no match, for an owner of the workspace. */
  readonly unmatched: (caller: Caller, workspaceSlug: string) => Promise<KelpieMemberOutcome<UnmatchedMembersView>>
}

/** A successful members read, as Kelpie sent it, as the cache holds it. Clean a member before showing them. */
export interface KelpieMembersFound {
  readonly kind: 'found'
  readonly members: readonly KelpieMember[]
}

export interface KelpieMemberServiceDependencies {
  readonly db: Database
  readonly registry: RecordTypeRegistry
  readonly cipher: SecretCipher
  readonly client: KelpieClient
  readonly logger: Logger
  /** Holds members reads and the reads in flight. Built by `createKelpieMembersCache`. */
  readonly membersCache: KelpieMembersCache
}

/** What the service holds between reads, in process memory only. */
export interface KelpieMembersCache {
  /** Successful reads, for one minute. */
  readonly found: TimedCache<KelpieMembersFound>
  /** Reads Kelpie failed, for 15 seconds, so a failing Kelpie is not called on every page. */
  readonly failed: TimedCache<KelpieMembersUnavailable>
  /** The read in flight for each cache key, so reads that start together make one call. */
  readonly inFlight: Map<string, Promise<KelpieMembersFound | KelpieMembersUnavailable>>
}

/** How long one members read is held. A restart empties the cache, and nothing is written to disk. */
export const KELPIE_MEMBERS_CACHE_TTL_MS = 60_000

/** The most connections whose members are held at once. One per Lumen workspace, so far more than there are. */
const KELPIE_MEMBERS_CACHE_MAX_ENTRIES = 100

/** How long a read Kelpie failed is held: short, so a fixed key or a recovered Kelpie shows soon. */
export const KELPIE_MEMBERS_FAILURE_TTL_MS = 15_000

/** A members cache: successful reads for one minute, failed reads for 15 seconds. `now` is the clock entries expire by. */
export function createKelpieMembersCache(now: () => number): KelpieMembersCache {
  return {
    found: createTimedCache<KelpieMembersFound>({ ttlMs: KELPIE_MEMBERS_CACHE_TTL_MS, maxEntries: KELPIE_MEMBERS_CACHE_MAX_ENTRIES, now }),
    failed: createTimedCache<KelpieMembersUnavailable>({ ttlMs: KELPIE_MEMBERS_FAILURE_TTL_MS, maxEntries: KELPIE_MEMBERS_CACHE_MAX_ENTRIES, now }),
    inFlight: new Map(),
  }
}

const NOT_CONNECTED: KelpieMembersUnavailable = {
  kind: 'unavailable',
  reason: 'not_connected',
  message: 'This workspace’s Kelpie connection has no saved key. An owner can connect it again in Settings.',
}

const NOT_CHECKED: KelpieMembersUnavailable = {
  kind: 'unavailable',
  reason: 'not_checked',
  message: 'Lumen does not know which Kelpie workspace this connection reaches. An owner can test the connection in Settings.',
}

/** A connection as this service reads it. The key is still sealed. */
interface ConnectionRow {
  readonly workspaceId: string
  readonly workspaceSlug: string
  readonly workspaceName: string
  readonly baseUrl: string
  readonly sealedKey: string | null
  readonly kelpieWorkspaceId: string | null
  readonly kelpieWorkspaceName: string | null
}

/** The workspace with this id in the scope, or null. */
function findReachableWorkspaceById(scope: WorkspaceScope, workspaceId: string): ScopedWorkspace | null {
  return scope.workspaces.find((candidate) => candidate.id === workspaceId) ?? null
}

function ok<Value>(value: Value): { readonly kind: 'ok'; readonly value: Value } {
  return { kind: 'ok', value }
}

function refused(refusal: KelpieMemberRefusal): { readonly kind: 'refused'; readonly refusal: KelpieMemberRefusal } {
  return { kind: 'refused', refusal }
}

export function createKelpieMemberService(dependencies: KelpieMemberServiceDependencies): KelpieMemberService {
  return {
    matchesForPerson: (caller, personId) => matchesForPerson(dependencies, caller, personId),
    unmatched: (caller, workspaceSlug) => unmatched(dependencies, caller, workspaceSlug),
  }
}

async function matchesForPerson(dependencies: KelpieMemberServiceDependencies, caller: Caller, personId: string): Promise<KelpieMemberOutcome<readonly PersonKelpieMatch[]>> {
  if (!isStorableId(personId)) {
    return refused('not_found')
  }

  const scope = await loadWorkspaceScope(dependencies.db, caller.actor, editorOnlyStatusesOf(dependencies.registry))
  const [person] = await dependencies.db
    .select({ email: sql<string | null>`${record.fields} ->> 'email'`, workspaceId: record.workspaceId })
    .from(record)
    .where(and(withinScope(scope, record), eq(record.id, personId), eq(record.type, PERSON_RECORD_TYPE)))

  if (person === undefined) {
    return refused('not_found')
  }

  // The Person type requires an email, stored in lower case. A row without one simply matches no one.
  const email = person.email
  // Owners only, as for the unmatched list: a match tells whether an address is a Kelpie member.
  if (findReachableWorkspaceById(scope, person.workspaceId)?.role !== 'owner') {
    return ok([])
  }

  // The Person's own workspace only: it is in the scope, since the Person was read through it.
  const connections = await connectionRows(dependencies.db, scope, person.workspaceId)

  const matches = await Promise.all(
    connections.map(async (connection): Promise<PersonKelpieMatch> => {
      const read = await readMembers(dependencies, connection)

      return {
        workspace: { slug: connection.workspaceSlug, name: connection.workspaceName },
        kelpieWorkspaceName: connection.kelpieWorkspaceName,
        match: read.kind === 'unavailable' ? read : personMatchOf(matchPerson({ email }, read.members)),
      }
    }),
  )

  return ok(matches)
}

function personMatchOf(found: PersonMemberMatch<KelpieMember>): PersonKelpieMatchState {
  if (found.kind !== 'matched') {
    return found
  }

  const shown = cleanMember(found.member)

  return { kind: 'matched', member: { name: shown.name, role: shown.role } }
}

async function unmatched(dependencies: KelpieMemberServiceDependencies, caller: Caller, workspaceSlug: string): Promise<KelpieMemberOutcome<UnmatchedMembersView>> {
  const scope = await loadWorkspaceScope(dependencies.db, caller.actor, editorOnlyStatusesOf(dependencies.registry))
  const reached = findReachableWorkspace(scope, workspaceSlug)

  if (reached === null) {
    return refused('not_found')
  }

  if (reached.role !== 'owner') {
    return refused('forbidden')
  }

  const [connection] = await connectionRows(dependencies.db, scope, reached.id)

  if (connection === undefined || connection.sealedKey === null) {
    return ok({ kind: 'not_connected' })
  }

  const read = await readMembers(dependencies, connection)

  if (read.kind === 'unavailable') {
    return ok(read)
  }

  const people = await listActivePersonsForMatching(dependencies.db, scope, reached.id)
  const result = matchMembers(people, read.members)

  return ok({
    kind: 'read',
    kelpieWorkspaceName: connection.kelpieWorkspaceName,
    // Never the email: the list names Persons by id and name only.
    people: result.unmatchedPeople.map((person) => ({ id: person.id, name: person.title })),
    members: result.unmatchedMembers.map(memberView),
    ambiguous: result.ambiguous.map((group) => ({ email: cleanText(group.email), members: group.members.map(memberView) })),
  })
}

function memberView(member: KelpieMember): KelpieMemberView {
  const shown = cleanMember(member)

  return { name: shown.name, email: shown.email, role: shown.role }
}

function connectionRows(db: Database, scope: WorkspaceScope, workspaceId: string | undefined): Promise<readonly ConnectionRow[]> {
  return db
    .select({
      workspaceId: kelpieConnection.workspaceId,
      workspaceSlug: workspace.slug,
      workspaceName: workspace.name,
      baseUrl: kelpieConnection.baseUrl,
      sealedKey: kelpieConnection.sealedKey,
      kelpieWorkspaceId: kelpieConnection.kelpieWorkspaceId,
      kelpieWorkspaceName: kelpieConnection.kelpieWorkspaceName,
    })
    .from(kelpieConnection)
    .innerJoin(workspace, eq(workspace.id, kelpieConnection.workspaceId))
    .where(withinScope(scope, kelpieConnection, workspaceId))
    .orderBy(asc(workspace.name), asc(workspace.id))
}

/**
 * The connection's members, from the cache, from a read already in flight,
 * or read live. The connection checks run before the cache, so a connection
 * that has gone or not been checked never serves a list from it.
 */
async function readMembers(dependencies: KelpieMemberServiceDependencies, connection: ConnectionRow): Promise<KelpieMembersFound | KelpieMembersUnavailable> {
  if (connection.sealedKey === null) {
    return NOT_CONNECTED
  }

  if (connection.kelpieWorkspaceId === null) {
    return NOT_CHECKED
  }

  // The Kelpie workspace is part of the key, so a connection that now reaches another one never reads the old list.
  const cacheKey = JSON.stringify([connection.workspaceId, connection.kelpieWorkspaceId])
  const cache = dependencies.membersCache
  const held = cache.found.get(cacheKey) ?? cache.failed.get(cacheKey) ?? cache.inFlight.get(cacheKey) ?? null

  if (held !== null) {
    return held
  }

  const reading = readLive(dependencies, { ...connection, sealedKey: connection.sealedKey, kelpieWorkspaceId: connection.kelpieWorkspaceId }, cacheKey)

  cache.inFlight.set(cacheKey, reading)

  try {
    return await reading
  } finally {
    cache.inFlight.delete(cacheKey)
  }
}

/** One live read of a connection's members, held in the cache by its outcome. A key that will not open is not held: it is local, and costs Kelpie nothing. */
async function readLive(
  dependencies: KelpieMemberServiceDependencies,
  connection: ConnectionRow & { readonly sealedKey: string; readonly kelpieWorkspaceId: string },
  cacheKey: string,
): Promise<KelpieMembersFound | KelpieMembersUnavailable> {
  let apiKey: string

  try {
    apiKey = dependencies.cipher.open(connection.sealedKey, connection.workspaceId)
  } catch (error: unknown) {
    // A saved key that will not open needs the owner to connect again. Anything else is a bug.
    if (error instanceof SecretOpenError) {
      return { kind: 'unavailable', reason: 'key_unreadable', message: KELPIE_FAILURE_MESSAGES.key_unreadable }
    }

    throw error
  }

  const read = await dependencies.client.members(connection.baseUrl, apiKey, connection.kelpieWorkspaceId)

  // Never the names or emails: the log carries ids, codes and counts only.
  dependencies.logger.info('kelpie: members read', {
    workspaceId: connection.workspaceId,
    result: read.kind,
    failure: read.kind === 'failing' ? read.failure : null,
    count: read.kind === 'found' ? read.members.length : null,
  })

  if (read.kind === 'failing') {
    const failed: KelpieMembersUnavailable = { kind: 'unavailable', reason: read.failure, message: KELPIE_FAILURE_MESSAGES[read.failure] }

    dependencies.membersCache.failed.set(cacheKey, failed)

    return failed
  }

  const found: KelpieMembersFound = { kind: 'found', members: read.members }

  dependencies.membersCache.found.set(cacheKey, found)

  return found
}

/** Text from Kelpie as Lumen shows it: hidden characters removed, on one line, cut to the snapshot name limit. Pure. */
function cleanText(text: string): string {
  return truncateText(cleanName(text), EXTERNAL_REF_DISPLAY_NAME_MAX_CHARACTERS)
}

/** A member with their name, email and role cleaned for display. Never used for matching. Pure. */
function cleanMember(member: KelpieMember): KelpieMember {
  const email = member.email === null ? '' : cleanText(member.email)
  const role = member.role === null ? '' : cleanText(member.role)

  return { id: member.id, name: cleanText(member.name), email: email === '' ? null : email, role: role === '' ? null : role }
}
