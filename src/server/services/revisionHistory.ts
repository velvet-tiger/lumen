import { z } from 'zod'

import { revisionActorOf } from '../actor.ts'
import type { DatabaseExecutor } from '../db/connection.ts'
import { listRecordSummaries } from '../db/recordReads.ts'
import { countHiddenRevisions, findRevision, listRevisions } from '../db/revisionReads.ts'
import type { RevisionWithActorRow } from '../db/revisionReads.ts'
import type { RevisionActorKind, RevisionExternalRef, RevisionProvenance, RevisionSurface, RevisionTag } from '../db/revisionWrites.ts'
import { REVISION_ACTOR_KINDS, REVISION_SURFACES } from '../db/schema/index.ts'
import type { WorkspaceScope } from '../db/workspaceScope.ts'
import type { Provenance } from '../records/provenance.ts'
import { PERSON_RECORD_TYPE } from '../records/recordTypes.ts'
import type { RecordCaller } from './records.ts'

/**
 * A record's history (VEL-527, ADR-0013): its revisions as callers see them,
 * and the provenance a write puts in the revision it makes. The record
 * service reaches the workspace and the record first; everything here works
 * inside that reach. Knows nothing about HTTP.
 */

/**
 * The credential that acted for the account, by its name now. An API key is
 * named by its name. An MCP client is named by its client name, or by the host
 * it asked from when it has none. `deleted` when the credential's row is gone,
 * and then its name is unknown. A key or connection a person revoked keeps its
 * row, so it still has its name.
 */
export interface RevisionCredentialView {
  readonly kind: 'api_key' | 'oauth_grant'
  readonly name: string | null
  readonly deleted: boolean
}

/** Who made a revision. `name` is their account's name now, or null when there is no account. */
export interface RevisionActorView {
  readonly kind: RevisionActorKind
  readonly accountId: string | null
  readonly name: string | null
  /** The API key or MCP client the account acted through, or null when none did. */
  readonly credential: RevisionCredentialView | null
}

/** One revision as a history list shows it: who, when, where from, why, and a short envelope. */
export interface RevisionSummaryView {
  readonly revision: number
  readonly createdAt: Date
  readonly actor: RevisionActorView
  readonly surface: RevisionSurface
  readonly summary: string | null
  readonly sources: readonly string[]
  /** For a revert: the revision whose content it restored. */
  readonly revertedFrom: number | null
  readonly title: string
  readonly status: string
  readonly archived: boolean
  /** Set when a platform admin removed this revision's content (VEL-578, ADR-0021). The content then reads as placeholders. */
  readonly redactedAt: Date | null
}

/** One revision in full: the record as that revision left it. */
export interface RevisionView extends RevisionSummaryView {
  readonly slug: string
  readonly owner: RevisionOwnerView | null
  readonly body: string
  /** As stored. An old revision may hold fields the type has since changed, so they are not read through it. */
  readonly fields: Readonly<Record<string, unknown>>
  readonly classification: string | null
  readonly reviewBy: string | null
  /** With the names they had at the time. */
  readonly tags: readonly RevisionTag[]
  /** The record's external references at the time, with the names their snapshots had (ADR-0026). Revisions made before VEL-557 hold none. */
  readonly externalRefs: readonly RevisionExternalRef[]
}

/** The owner a revision names. `name` is the Person's name now when they are a current Person the caller can read (ADR-0031), else null. */
export interface RevisionOwnerView {
  readonly id: string
  readonly name: string | null
}

export interface RevisionPage {
  /** Newest first. */
  readonly revisions: readonly RevisionSummaryView[]
  /** Pass back to get the next page. Null on the last page. */
  readonly nextCursor: string | null
  /** How many of the record's revisions the caller may not see: drafts, for a viewer (ADR-0011). */
  readonly hiddenCount: number
}

export interface ListRevisionsInput {
  /** From a previous page's `nextCursor`. */
  readonly cursor?: string
  /** 1 to REVISION_PAGE_LIMIT_MAX. */
  readonly limit?: number
}

export const REVISION_PAGE_LIMIT_DEFAULT = 50
export const REVISION_PAGE_LIMIT_MAX = 100

/** The largest revision number: `revision` is a Postgres integer, which refuses anything larger with an error, not a refusal. */
export const REVISION_NUMBER_MAX = 2_147_483_647

/** A cursor is the last revision number on the page. The longest a revision number gets in text. */
export const REVISION_CURSOR_MAX_CHARACTERS = 10

const CURSOR_PATTERN = /^[1-9][0-9]{0,9}$/u

/** The revision a cursor names, or null when it is not one this service made. Pure. */
export function decodeRevisionCursor(cursor: string): number | null {
  const revision = CURSOR_PATTERN.test(cursor) ? Number(cursor) : null

  return revision !== null && revision <= REVISION_NUMBER_MAX ? revision : null
}

/** The provenance of a write by `caller`, as its revision records it. Pure. */
export function revisionProvenance(caller: RecordCaller, provenance: Provenance, revertedFrom: number | null = null): RevisionProvenance {
  return {
    ...revisionActorOf(caller.actor),
    surface: caller.surface,
    summary: provenance.summary ?? null,
    sources: provenance.sources ?? [],
    revertedFrom,
  }
}

const storedTagsSchema = z.array(z.object({ id: z.string().min(1), name: z.string().min(1) }).strict())
const storedSourcesSchema = z.array(z.string().min(1))
const storedExternalRefsSchema = z.array(
  z.object({ provider: z.string().min(1), objectType: z.string().min(1), externalId: z.string().min(1), displayName: z.string().min(1) }).strict(),
)
const storedFieldsSchema = z.record(z.string(), z.unknown())
const actorKindSchema = z.enum(REVISION_ACTOR_KINDS)
const surfaceSchema = z.enum(REVISION_SURFACES)

/** Thrown when a stored revision breaks the shape Lumen writes. The database checks most of it, so this means a bug. */
export class StoredRevisionMismatchError extends Error {
  override readonly name = 'StoredRevisionMismatchError'
}

function parseStored<Output>(schema: z.ZodType<Output>, value: unknown, row: RevisionWithActorRow, what: string): Output {
  const parsed = schema.safeParse(value)

  if (!parsed.success) {
    throw new StoredRevisionMismatchError(`Revision ${row.revision.revision} of record ${row.revision.recordId} has ${what} Lumen never writes: ${z.prettifyError(parsed.error)}`)
  }

  return parsed.data
}

/** The external references a stored revision held, from its column. Pure. */
export function storedExternalRefs(value: unknown, row: RevisionWithActorRow): readonly RevisionExternalRef[] {
  return parseStored(storedExternalRefsSchema, value, row, 'external references')
}

/** The credential a revision was made through, for an API key or an MCP client. Pure. */
function credentialView(row: RevisionWithActorRow, kind: RevisionActorKind): RevisionCredentialView | null {
  if (row.revision.actorCredentialId === null) {
    return null
  }

  if (kind === 'api_key') {
    return row.credentialRowId === null ? { kind, name: null, deleted: true } : { kind, name: row.credentialName, deleted: false }
  }

  if (kind === 'oauth_grant') {
    return row.connectionRowId === null ? { kind, name: null, deleted: true } : { kind, name: row.clientName ?? row.clientHost, deleted: false }
  }

  return null
}

/** A stored revision as a history list shows it. Pure. Shared with the activity feed (VEL-551). */
export function toSummaryView(row: RevisionWithActorRow): RevisionSummaryView {
  const stored = row.revision
  const kind = parseStored(actorKindSchema, stored.actorKind, row, 'an actor kind')

  return {
    revision: stored.revision,
    createdAt: stored.createdAt,
    actor: { kind, accountId: stored.actorAccountId, name: row.actorName, credential: credentialView(row, kind) },
    surface: parseStored(surfaceSchema, stored.surface, row, 'a surface'),
    summary: stored.summary,
    sources: parseStored(storedSourcesSchema, stored.sources, row, 'sources'),
    revertedFrom: stored.revertedFrom,
    title: stored.title,
    status: stored.status,
    archived: stored.archived,
    redactedAt: stored.redactedAt,
  }
}

/** A stored revision in full, with its owner's current name if they are a current Person. Pure. */
function toView(row: RevisionWithActorRow, ownerName: string | null): RevisionView {
  const stored = row.revision

  return {
    ...toSummaryView(row),
    slug: stored.slug,
    owner: stored.ownerId === null ? null : { id: stored.ownerId, name: ownerName },
    body: stored.body,
    fields: parseStored(storedFieldsSchema, stored.fields, row, 'fields'),
    classification: stored.classification,
    reviewBy: stored.reviewBy,
    tags: parseStored(storedTagsSchema, stored.tags, row, 'tags'),
    externalRefs: storedExternalRefs(stored.externalRefs, row),
  }
}

/** Where a history read is: the caller's scope, the workspace and the record, already reached. */
export interface HistoryTarget {
  readonly scope: WorkspaceScope
  readonly workspaceId: string
  readonly recordId: string
}

/** A page of the record's history, newest first, and how many revisions the caller may not see. Reads only. */
export async function readRevisionPage(db: DatabaseExecutor, target: HistoryTarget, page: { readonly before: number | null; readonly limit: number }): Promise<RevisionPage> {
  // One more than asked for says whether there is a next page.
  const rows = await listRevisions(db, target.scope, { workspaceId: target.workspaceId, recordId: target.recordId, before: page.before, limit: page.limit + 1 })
  const shown = rows.slice(0, page.limit)
  const last = shown.at(-1)

  return {
    revisions: shown.map(toSummaryView),
    nextCursor: rows.length > page.limit && last !== undefined ? String(last.revision.revision) : null,
    hiddenCount: await countHiddenRevisions(db, target.scope, target.workspaceId, target.recordId),
  }
}

/** One revision in full, or null when there is none the caller may see. Reads only. */
export async function readRevision(db: DatabaseExecutor, target: HistoryTarget, revision: number): Promise<RevisionView | null> {
  const row = await findRevision(db, target.scope, { workspaceId: target.workspaceId, recordId: target.recordId, revision })

  if (row === null) {
    return null
  }

  const ownerId = row.revision.ownerId
  const [owner] = ownerId === null ? [] : await listRecordSummaries(db, target.scope, [ownerId])
  const ownerName = owner !== undefined && owner.type === PERSON_RECORD_TYPE && owner.archivedAt === null ? owner.title : null

  return toView(row, ownerName)
}
