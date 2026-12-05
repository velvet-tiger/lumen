import { lockPlatformAdminForShare } from '../auth/platformAdmins.ts'
import type { AuditSurface } from '../audit/events.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database } from '../db/connection.ts'
import { lockRevisionForRedaction, removeRevisionContent } from '../db/revisionRedactions.ts'
import type { Logger } from '../logger.ts'
import { revisionRedactionRefusal } from '../records/revisionRedaction.ts'
import type { RevisionRedactionReason, RevisionRedactionRefusal } from '../records/revisionRedaction.ts'

/**
 * Removing one revision's content (VEL-578, ADR-0021). A platform admin does
 * this from the admin screens or the admin routes, with no membership in the
 * workspace, so nothing here reads the content. Knows nothing about HTTP.
 *
 * The removal and its audit entry commit together. The entry holds the
 * record's id, the revision number and the reason, never the content.
 */

export interface RevisionRedactionDependencies {
  readonly db: Database
  readonly logger: Logger
  readonly now: () => Date
}

/** The platform admin who removes the content. Their account is the actor. */
export interface RevisionRedactionCaller {
  readonly accountId: string
  readonly email: string
  readonly surface: AuditSurface
}

export interface RedactRevisionInput {
  readonly workspaceSlug: string
  readonly recordId: string
  readonly revision: number
  readonly reason: RevisionRedactionReason
}

export interface RedactedRevision {
  readonly revision: number
  readonly redactedAt: Date
}

/** `not_found` covers a workspace, record or revision that is absent, and a caller who is not a platform admin. */
export type RedactRevisionOutcome =
  | { readonly kind: 'ok'; readonly value: RedactedRevision }
  | { readonly kind: 'refused'; readonly refusal: 'not_found' | RevisionRedactionRefusal }

function refused(refusal: 'not_found' | RevisionRedactionRefusal): RedactRevisionOutcome {
  return { kind: 'refused', refusal }
}

/**
 * Removes the content of `input.revision` and writes its audit entry, in one
 * transaction. The admin is checked again inside it, with the row locked, as
 * the hard delete is. The caller has already passed the route's own check.
 */
export async function redactRevision(
  dependencies: RevisionRedactionDependencies,
  caller: RevisionRedactionCaller,
  input: RedactRevisionInput,
): Promise<RedactRevisionOutcome> {
  const { db, logger, now } = dependencies
  const at = now()

  const outcome = await db.transaction(async (tx): Promise<RedactRevisionOutcome> => {
    if (!(await lockPlatformAdminForShare(tx, caller.accountId))) {
      return refused('not_found')
    }

    const target = await lockRevisionForRedaction(tx, {
      workspaceSlug: input.workspaceSlug,
      recordId: input.recordId,
      revision: input.revision,
    })

    if (target === null) {
      return refused('not_found')
    }

    const problem = revisionRedactionRefusal({ revision: input.revision, currentRevision: target.currentRevision, redactedAt: target.redactedAt })

    if (problem !== null) {
      return refused(problem)
    }

    await removeRevisionContent(tx, { workspaceId: target.workspaceId, recordId: input.recordId, revision: input.revision }, { accountId: caller.accountId, at })
    await recordAuditEntry(drizzleAuditWriter(tx), {
      action: 'record.revision_redacted',
      actor: { kind: 'account', accountId: caller.accountId, email: caller.email },
      surface: caller.surface,
      workspaceId: target.workspaceId,
      targetId: input.recordId,
      details: { revision: input.revision, reason: input.reason },
    })

    return { kind: 'ok', value: { revision: input.revision, redactedAt: at } }
  })

  if (outcome.kind === 'ok') {
    logger.info('revisions: content removed', { by: caller.accountId, recordId: input.recordId, revision: input.revision, reason: input.reason })
  }

  return outcome
}
