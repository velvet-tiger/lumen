import { z } from 'zod'

import { isPlatformAdmin } from '../auth/platformAdmins.ts'
import { AUDIT_POSITION_TIME_PATTERN, listAuditEntries } from '../db/auditReads.ts'
import type { AuditEntryRow, AuditPosition, AuditReadScope } from '../db/auditReads.ts'
import type { Database } from '../db/connection.ts'
import { findWorkspaceBySlug } from '../db/workspaceReads.ts'
import { findReachableWorkspace, loadAccountWorkspaceScope } from '../db/workspaceScope.ts'
import type { WorkspaceScope } from '../db/workspaceScope.ts'

/**
 * Reading the audit log. Knows nothing about HTTP. There is no way here, or
 * anywhere in the app, to change or delete an entry.
 *
 * A platform admin sees every entry, the one exception to workspace scope,
 * because the log is how platform-level events (sign-ins, invitations to sign
 * in) are reviewed at all. A workspace owner sees the entries of the
 * workspaces they own, and nothing platform-level. Anyone else, and an owner
 * asking for a workspace they do not own, gets `not_found`, the same answer
 * as for a workspace that does not exist (ADR-0003).
 */

export type AuditRefusal = 'not_found' | 'invalid_cursor'

export type AuditOutcome<Value> =
  | { readonly kind: 'ok'; readonly value: Value }
  | { readonly kind: 'refused'; readonly refusal: AuditRefusal }

/** The most entries one page holds. */
export const AUDIT_PAGE_LIMIT_MAX = 100

export interface AuditListRequest {
  readonly workspaceSlug: string | null
  /** From a previous page's `nextCursor`. */
  readonly cursor: string | null
  /** 1 to AUDIT_PAGE_LIMIT_MAX. */
  readonly limit: number
}

export interface AuditPage {
  readonly entries: readonly AuditEntryRow[]
  /** Pass back to get the next, older page. Null on the last page. */
  readonly nextCursor: string | null
}

export interface AuditService {
  readonly listEntries: (accountId: string, request: AuditListRequest) => Promise<AuditOutcome<AuditPage>>
  /** True for a platform admin or the owner of any workspace. Changes nothing. */
  readonly canViewAuditLog: (accountId: string) => Promise<boolean>
}

const positionSchema = z.object({ t: z.string().regex(AUDIT_POSITION_TIME_PATTERN), id: z.string().min(1).max(200) }).strict()

/**
 * True when `time` (to the microsecond, in UTC) names a moment that exists
 * and Postgres reads. Pure.
 *
 * The pattern allows years 0000 to 9999. JavaScript reads year 0000 (1 BC),
 * but Postgres has no year 0 and refuses it. Years 0001 to 9999 are well
 * inside both ranges (Postgres reads up to 294276 AD).
 */
export function isRealTime(time: string): boolean {
  const parsed = new Date(time)

  if (Number(time.slice(0, 4)) < 1) {
    return false
  }

  // Date keeps milliseconds only, so compare up to those.
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 23) === time.slice(0, 23)
}

/** An opaque cursor for a position. Pure. */
export function encodeAuditCursor(position: AuditPosition): string {
  return Buffer.from(JSON.stringify({ t: position.occurredAt, id: position.id })).toString('base64url')
}

/** The position a cursor names, or null when it is not one this service made. Pure. */
export function decodeAuditCursor(cursor: string): AuditPosition | null {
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

  const parsed = positionSchema.safeParse(decoded)

  // The pattern alone allows impossible dates such as month 99, which
  // Postgres would refuse with an error. A real date reads back the same.
  if (!parsed.success || !isRealTime(parsed.data.t)) {
    return null
  }

  return { occurredAt: parsed.data.t, id: parsed.data.id }
}

/** The caller's scope cut down to the workspaces they own. */
function ownedScope(scope: WorkspaceScope): WorkspaceScope {
  return { ...scope, workspaces: scope.workspaces.filter((candidate) => candidate.role === 'owner') }
}

function refused<Value>(refusal: AuditRefusal): AuditOutcome<Value> {
  return { kind: 'refused', refusal }
}

/** What the caller may read, and which workspace to narrow to, or why not. */
async function readScope(
  db: Database,
  accountId: string,
  workspaceSlug: string | null,
): Promise<AuditOutcome<{ readonly scope: AuditReadScope; readonly workspaceId: string | null }>> {
  if (await isPlatformAdmin(db, accountId)) {
    if (workspaceSlug === null) {
      return { kind: 'ok', value: { scope: { kind: 'all' }, workspaceId: null } }
    }

    const found = await findWorkspaceBySlug(db, workspaceSlug)

    return found === null ? refused('not_found') : { kind: 'ok', value: { scope: { kind: 'all' }, workspaceId: found.id } }
  }

  const owned = ownedScope(await loadAccountWorkspaceScope(db, accountId))

  if (owned.workspaces.length === 0) {
    return refused('not_found')
  }

  if (workspaceSlug === null) {
    return { kind: 'ok', value: { scope: { kind: 'workspaces', scope: owned }, workspaceId: null } }
  }

  const reached = findReachableWorkspace(owned, workspaceSlug)

  return reached === null ? refused('not_found') : { kind: 'ok', value: { scope: { kind: 'workspaces', scope: owned }, workspaceId: reached.id } }
}

export function createAuditService(dependencies: { readonly db: Database }): AuditService {
  const { db } = dependencies

  return {
    listEntries: async (accountId, request) => {
      if (!Number.isInteger(request.limit) || request.limit < 1 || request.limit > AUDIT_PAGE_LIMIT_MAX) {
        throw new RangeError(`An audit page holds 1 to ${AUDIT_PAGE_LIMIT_MAX} entries, not ${request.limit}`)
      }

      const after = request.cursor === null ? null : decodeAuditCursor(request.cursor)

      if (request.cursor !== null && after === null) {
        return refused('invalid_cursor')
      }

      const reached = await readScope(db, accountId, request.workspaceSlug)

      if (reached.kind === 'refused') {
        return reached
      }

      // One more than asked for says whether there is a next page.
      const rows = await listAuditEntries(db, { ...reached.value, after, limit: request.limit + 1 })
      const entries = rows.slice(0, request.limit)
      const last = entries.at(-1)

      return {
        kind: 'ok',
        value: { entries, nextCursor: rows.length > request.limit && last !== undefined ? encodeAuditCursor(last.position) : null },
      }
    },

    canViewAuditLog: async (accountId) => {
      if (await isPlatformAdmin(db, accountId)) {
        return true
      }

      return ownedScope(await loadAccountWorkspaceScope(db, accountId)).workspaces.length > 0
    },
  }
}
