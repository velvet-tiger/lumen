import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import { AUDIT_EVENTS, auditSurfaceSchema } from './events.ts'
import type { AuditActorKind, AuditDetailValue, AuditEntry, AuditSurface, AuditTargetType } from './events.ts'

/**
 * Writing audit entries. There is no function here, or anywhere in Lumen, to
 * change or delete one, and the database refuses both (migration 0005).
 *
 * Every write goes through `recordAuditEntry`, which checks the entry against
 * the event registry first. A malformed entry throws, so the transaction it
 * belongs to rolls back and the change it would have recorded never happens.
 */

/** One row of `audit_entry`, as Lumen writes it. `occurred_at` is the database's own clock. */
export interface AuditRow {
  readonly id: string
  readonly action: string
  readonly actorKind: AuditActorKind
  readonly actorAccountId: string | null
  readonly actorCredentialId: string | null
  readonly actorEmail: string | null
  readonly surface: AuditSurface
  readonly workspaceId: string | null
  readonly targetType: AuditTargetType | null
  readonly targetId: string | null
  readonly details: Readonly<Record<string, AuditDetailValue>>
  readonly ipAddress: string | null
}

/**
 * Where a row goes: a Drizzle transaction (`db/auditWrites.ts`) or Better
 * Auth's current transaction (`auth/createAuth.ts`). Insert only.
 */
export interface AuditWriter {
  readonly insert: (row: AuditRow) => Promise<void>
}

/** Thrown for an entry that does not match the registry: a bug in the caller. */
export class InvalidAuditEntryError extends Error {
  override readonly name = 'InvalidAuditEntryError'
}

const idSchema = z.string().min(1)

/** Checks an entry against the registry and turns it into a row. Pure, apart from the new id. */
export function toAuditRow(entry: AuditEntry): AuditRow {
  const event = AUDIT_EVENTS[entry.action]
  const details = event.details.safeParse(entry.details)

  if (!details.success) {
    throw new InvalidAuditEntryError(`Audit entry ${entry.action} has invalid details: ${z.prettifyError(details.error)}`)
  }

  if ((event.target === null) !== (entry.targetId === null) || (entry.targetId !== null && !idSchema.safeParse(entry.targetId).success)) {
    throw new InvalidAuditEntryError(`Audit entry ${entry.action} must ${event.target === null ? 'have no' : 'name a'} target`)
  }

  if (!auditSurfaceSchema.safeParse(entry.surface).success) {
    throw new InvalidAuditEntryError(`Audit entry ${entry.action} has an unknown surface`)
  }

  const actor = entry.actor

  return {
    id: randomUUID(),
    action: entry.action,
    actorKind: actor.kind,
    actorAccountId: actor.kind === 'account' || actor.kind === 'api_key' || actor.kind === 'oauth_grant' ? actor.accountId : null,
    actorCredentialId: actor.kind === 'api_key' ? actor.keyId : actor.kind === 'oauth_grant' ? actor.connectionId : null,
    actorEmail: actor.kind === 'account' || actor.kind === 'anonymous' ? actor.email : null,
    surface: entry.surface,
    workspaceId: entry.workspaceId,
    targetType: event.target,
    targetId: entry.targetId,
    details: details.data,
    ipAddress: entry.ipAddress ?? null,
  }
}

/** Validates `entry` and writes it through `writer`. Throws, writing nothing, when the entry is invalid. */
export async function recordAuditEntry(writer: AuditWriter, entry: AuditEntry): Promise<void> {
  await writer.insert(toAuditRow(entry))
}
