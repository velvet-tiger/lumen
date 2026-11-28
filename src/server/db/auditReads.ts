import { and, desc, eq, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { z } from 'zod'

import { AUDIT_ACTOR_KINDS, AUDIT_SURFACES, AUDIT_TARGET_TYPES } from '../audit/events.ts'
import type { AuditActorKind, AuditDetailValue, AuditSurface, AuditTargetType } from '../audit/events.ts'
import type { Database } from './connection.ts'
import { auditEntry, workspace } from './schema/index.ts'
import { withinScope } from './workspaceScope.ts'
import type { WorkspaceScope } from './workspaceScope.ts'

/**
 * Reads of the audit log. Nothing here, or anywhere else, writes to it except
 * `audit/record.ts`, and nothing changes or deletes an entry.
 */

/**
 * Whose entries a read may return. `all` is a platform admin's. `workspaces`
 * is limited by the scope module, like every other workspace-owned read; the
 * service passes a scope holding only the workspaces the caller owns.
 */
export type AuditReadScope = { readonly kind: 'all' } | { readonly kind: 'workspaces'; readonly scope: WorkspaceScope }

/**
 * Where a page starts: the entry just after this one, newest first. The time
 * is the database's own text for `occurred_at`, to the microsecond, because a
 * JavaScript Date keeps only milliseconds and would skip or repeat entries.
 */
export interface AuditPosition {
  readonly occurredAt: string
  readonly id: string
}

/** `occurred_at` in UTC to the microsecond, in a form `::timestamptz` reads back exactly. */
export const AUDIT_POSITION_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u

export interface AuditEntryRow {
  readonly id: string
  readonly occurredAt: Date
  readonly position: AuditPosition
  readonly action: string
  readonly actorKind: AuditActorKind
  readonly actorAccountId: string | null
  readonly actorCredentialId: string | null
  readonly actorEmail: string | null
  readonly surface: AuditSurface
  readonly workspaceId: string | null
  /** Null for a platform-level entry, or when the workspace no longer exists. */
  readonly workspaceSlug: string | null
  readonly targetType: AuditTargetType | null
  readonly targetId: string | null
  readonly details: Readonly<Record<string, AuditDetailValue>>
  readonly ipAddress: string | null
}

export interface AuditPageQuery {
  readonly scope: AuditReadScope
  /** Only this workspace's entries. */
  readonly workspaceId: string | null
  readonly after: AuditPosition | null
  readonly limit: number
}

// The database allows only these values, so a parse failure means a broken
// constraint or a bad trigger: fail loudly rather than show a guess.
const rowSchema = z.object({
  actorKind: z.enum(AUDIT_ACTOR_KINDS),
  surface: z.enum(AUDIT_SURFACES),
  targetType: z.enum(AUDIT_TARGET_TYPES).nullable(),
  details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  positionTime: z.string().regex(AUDIT_POSITION_TIME_PATTERN),
})

function conditions(query: AuditPageQuery): SQL | undefined {
  const parts: SQL[] = []

  if (query.scope.kind === 'workspaces') {
    parts.push(withinScope(query.scope.scope, auditEntry, query.workspaceId ?? undefined))
  } else if (query.workspaceId !== null) {
    parts.push(eq(auditEntry.workspaceId, query.workspaceId))
  }

  if (query.after !== null) {
    parts.push(sql`(${auditEntry.occurredAt}, ${auditEntry.id}) < (${query.after.occurredAt}::timestamptz, ${query.after.id})`)
  }

  return and(...parts)
}

/** One page of entries, newest first. Changes nothing. */
export async function listAuditEntries(db: Database, query: AuditPageQuery): Promise<readonly AuditEntryRow[]> {
  const rows = await db
    .select({
      id: auditEntry.id,
      occurredAt: auditEntry.occurredAt,
      positionTime: sql<string>`to_char(${auditEntry.occurredAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      action: auditEntry.action,
      actorKind: auditEntry.actorKind,
      actorAccountId: auditEntry.actorAccountId,
      actorCredentialId: auditEntry.actorCredentialId,
      actorEmail: auditEntry.actorEmail,
      surface: auditEntry.surface,
      workspaceId: auditEntry.workspaceId,
      workspaceSlug: workspace.slug,
      targetType: auditEntry.targetType,
      targetId: auditEntry.targetId,
      details: auditEntry.details,
      ipAddress: auditEntry.ipAddress,
    })
    .from(auditEntry)
    .leftJoin(workspace, eq(workspace.id, auditEntry.workspaceId))
    .where(conditions(query))
    .orderBy(desc(auditEntry.occurredAt), desc(auditEntry.id))
    .limit(query.limit)

  return rows.map(({ positionTime, actorKind, surface, targetType, details, ...plain }) => {
    const checked = rowSchema.parse({ positionTime, actorKind, surface, targetType, details })

    return {
      ...plain,
      actorKind: checked.actorKind,
      surface: checked.surface,
      targetType: checked.targetType,
      details: checked.details,
      position: { occurredAt: checked.positionTime, id: plain.id },
    }
  })
}
