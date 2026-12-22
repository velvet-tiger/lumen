import { z } from 'zod'

import type { Caller } from '../actor.ts'
import { AUDIT_POSITION_TIME_PATTERN } from '../db/auditReads.ts'
import { countHiddenActivity, listActivity } from '../db/activityReads.ts'
import type { ActivityFilter, ActivityPosition, ActivityRow } from '../db/activityReads.ts'
import type { Database } from '../db/connection.ts'
import type { RevisionExternalRef } from '../db/revisionWrites.ts'
import { REVISION_SURFACES } from '../db/schema/index.ts'
import { findReachableWorkspace, loadWorkspaceScope } from '../db/workspaceScope.ts'
import { editorOnlyStatusesOf } from '../records/recordTypes.ts'
import type { RecordTypeRegistry } from '../records/recordTypes.ts'
import { isRealTime } from './audit.ts'
import { REVISION_NUMBER_MAX, storedExternalRefs, toSummaryView } from './revisionHistory.ts'
import type { RevisionSummaryView } from './revisionHistory.ts'

/**
 * The activity feed (VEL-551, plan §7.1): what changed in one workspace, newest
 * first, from revisions (ADR-0013). It is built on revisions, not the audit log,
 * so it shows only the records the caller can see. Knows nothing about HTTP;
 * `routes/activity.ts` is the adapter.
 */

/** The window a feed covers when the caller gives no dates: the last seven days. */
export const ACTIVITY_WINDOW_DEFAULT_MS = 7 * 24 * 60 * 60 * 1000

/** The longest window one feed covers. Counting the hidden changes reads every row in it. */
export const ACTIVITY_WINDOW_MAX_MS = 366 * 24 * 60 * 60 * 1000

const DAY_MS = 24 * 60 * 60 * 1000

/** The earliest instant a window may start at. Postgres refuses the year 0, which a JavaScript date allows. */
const EARLIEST_MS = Date.parse('0001-01-01T00:00:00.000Z')

/** The latest instant sent to Postgres. A later one gets a six-digit year in ISO 8601, which Postgres refuses. */
const LATEST_MS = Date.parse('9999-12-31T23:59:59.999Z')

export const ACTIVITY_PAGE_LIMIT_DEFAULT = 50
export const ACTIVITY_PAGE_LIMIT_MAX = 100

/** The longest cursor the service reads. A cursor holds a time, a record id and a revision number. */
export const ACTIVITY_CURSOR_MAX_CHARACTERS = 500

export type ActivityRefusal =
  /** No such workspace, or one the caller cannot reach. */
  | 'not_found'
  /** A filter or paging value has the wrong shape, or two filters contradict each other. */
  | 'invalid_filter'
  /** The registry has no record type with that name. */
  | 'unknown_type'
  /** The window's `from` is not before `to`, the window is longer than `ACTIVITY_WINDOW_MAX_MS`, or it starts before the year 1. */
  | 'invalid_window'
  /** The cursor is not one this service made. */
  | 'invalid_cursor'

export type ActivityOutcome = { readonly kind: 'ok'; readonly value: ActivityPage } | { readonly kind: 'refused'; readonly refusal: ActivityRefusal }

/**
 * What a change did, worked out from its revision and the one before. Most
 * people leave no summary, so the feed needs words of its own. `updated` is
 * every other change: an edit, new tags or a move in the handbook.
 */
export type ActivityAction = 'created' | 'updated' | 'reverted' | 'archived' | 'restored' | 'external_ref_added' | 'external_ref_removed'

/** One change in the feed: the revision as its record's history shows it, plus the record it belongs to. */
export interface ActivityEntryView extends RevisionSummaryView {
  readonly recordId: string
  readonly recordType: string
  readonly action: ActivityAction
}

export interface ActivityPage {
  /** Newest first. */
  readonly changes: readonly ActivityEntryView[]
  /** Pass back as `cursor` for the next, older page. Null on the last page. */
  readonly nextCursor: string | null
  /**
   * Changes a viewer may not see, made while a record they can see now was a
   * draft. Counted over the whole UTC days the window touches, so varying the
   * window tells nobody a change's time. Null when a surface, person or agents
   * filter is set: a count would then tell who made a hidden change, and how.
   */
  readonly hiddenCount: number | null
  /** The window read. `from` is inclusive and `to` is exclusive. */
  readonly window: { readonly from: Date; readonly to: Date }
}

/** What a caller asks for. Each absent filter is null. */
export interface ActivityRequest {
  readonly workspaceSlug: string
  readonly recordType: string | null
  readonly surface: string | null
  readonly actorAccountId: string | null
  /** True: changes made through an API key or an MCP client only. */
  readonly agents: boolean
  /** An ISO 8601 instant, UTC. Inclusive. */
  readonly from: string | null
  /** An ISO 8601 instant, UTC. Exclusive. Defaults to now. */
  readonly to: string | null
  readonly cursor: string | null
  readonly limit: number | null
}

export interface ActivityService {
  readonly list: (caller: Caller, request: ActivityRequest) => Promise<ActivityOutcome>
}

export interface ActivityServiceDependencies {
  readonly db: Database
  readonly registry: RecordTypeRegistry
  readonly now: () => Date
}

const noNul = (value: string): boolean => !value.includes('\u0000')

const requestSchema = z.object({
  workspaceSlug: z.string().min(1).max(100),
  recordType: z
    .string()
    .regex(/^[a-z][a-z_]*$/u)
    .max(50)
    .nullable(),
  surface: z.enum(REVISION_SURFACES).nullable(),
  actorAccountId: z.string().min(1).max(200).refine(noNul).nullable(),
  agents: z.boolean(),
  from: z.iso.datetime().nullable(),
  to: z.iso.datetime().nullable(),
  cursor: z.string().min(1).max(ACTIVITY_CURSOR_MAX_CHARACTERS).nullable(),
  limit: z.number().int().min(1).max(ACTIVITY_PAGE_LIMIT_MAX).nullable(),
})

const cursorSchema = z
  .object({
    t: z.string().regex(AUDIT_POSITION_TIME_PATTERN),
    r: z.string().min(1).max(200).refine(noNul),
    v: z.number().int().min(1).max(REVISION_NUMBER_MAX),
  })
  .strict()

/** An opaque cursor for a position. Pure. */
export function encodeActivityCursor(position: ActivityPosition): string {
  return Buffer.from(JSON.stringify({ t: position.createdAt, r: position.recordId, v: position.revision })).toString('base64url')
}

/** The position a cursor names, or null when it is not one this service made. Pure. */
export function decodeActivityCursor(cursor: string): ActivityPosition | null {
  let decoded: unknown

  try {
    decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch (error: unknown) {
    // Only text that is not JSON is expected here.
    if (!(error instanceof SyntaxError)) {
      throw error
    }

    return null
  }

  const parsed = cursorSchema.safeParse(decoded)

  // The pattern alone allows impossible dates, which Postgres would refuse with an error.
  if (!parsed.success || !isRealTime(parsed.data.t)) {
    return null
  }

  return { createdAt: parsed.data.t, recordId: parsed.data.r, revision: parsed.data.v }
}

/** The window a feed reads: `to` (default now) and `from` (default seven days before `to`), or null when it is empty, too long or before the year 1. Pure. */
export function windowOf(from: string | null, to: string | null, now: Date): { readonly from: Date; readonly to: Date } | null {
  const end = to === null ? now : new Date(to)
  const start = from === null ? new Date(end.getTime() - ACTIVITY_WINDOW_DEFAULT_MS) : new Date(from)
  const span = end.getTime() - start.getTime()

  return span > 0 && span <= ACTIVITY_WINDOW_MAX_MS && start.getTime() >= EARLIEST_MS ? { from: start, to: end } : null
}

/** The whole UTC days a window touches, for the hidden count. Pure. */
export function wholeDaysOf(span: { readonly from: Date; readonly to: Date }): { readonly from: Date; readonly to: Date } {
  return {
    from: new Date(Math.floor(span.from.getTime() / DAY_MS) * DAY_MS),
    to: new Date(Math.min(Math.ceil(span.to.getTime() / DAY_MS) * DAY_MS, LATEST_MS)),
  }
}

/** Which item a reference points at. Its name is left out: a refresh may rename it, and that is not a change to the record. */
function refKey(reference: RevisionExternalRef): string {
  return JSON.stringify([reference.provider, reference.objectType, reference.externalId])
}

/** True when `refs` holds an item `others` does not. Pure. */
function holdsNewRef(refs: readonly RevisionExternalRef[], others: readonly RevisionExternalRef[]): boolean {
  const known = new Set(others.map(refKey))

  return refs.some((reference) => !known.has(refKey(reference)))
}

/** What a row's change did. Pure. */
function actionOf(row: ActivityRow): ActivityAction {
  const { revision } = row

  if (revision.revision === 1) {
    return 'created'
  }

  if (revision.revertedFrom !== null) {
    return 'reverted'
  }

  // With no revision before it, there is nothing to compare.
  if (row.previousArchived === null) {
    return 'updated'
  }

  if (row.previousArchived !== revision.archived) {
    return revision.archived ? 'archived' : 'restored'
  }

  const before = storedExternalRefs(row.previousExternalRefs, row)
  const after = storedExternalRefs(revision.externalRefs, row)

  if (holdsNewRef(after, before)) {
    return 'external_ref_added'
  }

  return holdsNewRef(before, after) ? 'external_ref_removed' : 'updated'
}

/** A row as the feed shows it. Pure. */
function toEntryView(row: ActivityRow): ActivityEntryView {
  return { ...toSummaryView(row), recordId: row.revision.recordId, recordType: row.recordType, action: actionOf(row) }
}

/** A row's place in the feed, for the cursor that follows it. Pure. */
function positionOf(row: ActivityRow): ActivityPosition {
  return { createdAt: row.positionTime, recordId: row.revision.recordId, revision: row.revision.revision }
}

function refused(refusal: ActivityRefusal): ActivityOutcome {
  return { kind: 'refused', refusal }
}

export function createActivityService(dependencies: ActivityServiceDependencies): ActivityService {
  return {
    async list(caller, request) {
      const parsed = requestSchema.safeParse(request)

      if (!parsed.success) {
        return refused('invalid_filter')
      }

      const input = parsed.data

      if (input.agents && input.actorAccountId !== null) {
        return refused('invalid_filter')
      }

      if (input.recordType !== null && dependencies.registry.find(input.recordType) === null) {
        return refused('unknown_type')
      }

      const span = windowOf(input.from, input.to, dependencies.now())

      if (span === null) {
        return refused('invalid_window')
      }

      const after = input.cursor === null ? null : decodeActivityCursor(input.cursor)

      if (input.cursor !== null && after === null) {
        return refused('invalid_cursor')
      }

      const scope = await loadWorkspaceScope(dependencies.db, caller.actor, editorOnlyStatusesOf(dependencies.registry))
      const workspace = findReachableWorkspace(scope, input.workspaceSlug)

      if (workspace === null) {
        return refused('not_found')
      }

      const filter: ActivityFilter = {
        workspaceId: workspace.id,
        from: span.from,
        to: span.to,
        recordType: input.recordType,
        surface: input.surface,
        actorAccountId: input.actorAccountId,
        agentsOnly: input.agents,
      }
      const narrowed = input.surface !== null || input.actorAccountId !== null || input.agents
      const limit = input.limit ?? ACTIVITY_PAGE_LIMIT_DEFAULT
      // One more than the page says whether there is a next page.
      const rows = await listActivity(dependencies.db, scope, filter, { after, limit: limit + 1 })
      const shown = rows.slice(0, limit)
      const last = shown.at(-1)

      return {
        kind: 'ok',
        value: {
          changes: shown.map(toEntryView),
          nextCursor: rows.length > limit && last !== undefined ? encodeActivityCursor(positionOf(last)) : null,
          hiddenCount: narrowed
            ? null
            : await countHiddenActivity(dependencies.db, scope, { workspaceId: workspace.id, recordType: input.recordType, ...wholeDaysOf(span) }),
          window: span,
        },
      }
    },
  }
}
