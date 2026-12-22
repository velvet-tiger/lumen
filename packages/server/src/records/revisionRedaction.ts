import { z } from 'zod'

/**
 * Removing one revision's content (VEL-578, ADR-0021). The reasons a platform
 * admin gives, which the audit log keeps, and the rule for which revision may
 * be removed. Pure.
 *
 * The placeholder content is not here. Migration 0029's function writes it, so
 * the app never chooses what a removed revision holds.
 */

/** Why a revision's content is removed. Ids and words only: the log never holds the content itself. */
export const REVISION_REDACTION_REASONS = ['secret', 'patient_information', 'other'] as const

export type RevisionRedactionReason = (typeof REVISION_REDACTION_REASONS)[number]

export const revisionRedactionReasonSchema = z.enum(REVISION_REDACTION_REASONS)

/** Why a revision may not be removed. */
export type RevisionRedactionRefusal =
  /** The record is at this revision now. Save a clean version first, then remove this one. */
  | 'current_revision'
  /** Its content was removed before. */
  | 'already_redacted'

/**
 * Why `revision` may not have its content removed, or null when it may. The
 * record's current revision is refused, because the record would still hold
 * the content. A revision already removed is refused, so the first removal
 * stays the record of what was done. Pure.
 */
export function revisionRedactionRefusal(target: {
  readonly revision: number
  readonly currentRevision: number
  readonly redactedAt: Date | null
}): RevisionRedactionRefusal | null {
  if (target.revision === target.currentRevision) {
    return 'current_revision'
  }

  return target.redactedAt === null ? null : 'already_redacted'
}
