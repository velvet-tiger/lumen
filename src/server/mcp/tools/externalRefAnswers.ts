import type { RecordIssue } from '../../records/recordRules.ts'
import type { RecordExternalRefSummary } from '../../records/recordTypes.ts'
import type { ExternalRefRefusal, ExternalRefView, ExternalUnavailable, RecordExternalRefs } from '../../services/externalRefs.ts'
import { refusalText, WRITE_ARGUMENT_NAMES } from './recordAnswers.ts'

/**
 * The compact shapes of external references (VEL-564), shared by record_get,
 * external_ref_add and external_ref_remove. Keys are snake_case, like the rest
 * of the MCP tools. Pure.
 */

/** One reference a record holds: which item, its snapshot, and whether Kelpie no longer has it. */
export interface ExternalRefAnswer {
  readonly id: string
  readonly provider: string
  readonly object_type: string
  readonly label: string
  readonly external_id: string
  readonly display_name: string
  readonly summary: string | null
  readonly status: string | null
  readonly url: string
  readonly gone: boolean
  readonly refreshed_at: string
}

export function externalRefAnswerOf(ref: ExternalRefView): ExternalRefAnswer {
  return {
    id: ref.id,
    provider: ref.provider,
    object_type: ref.objectType,
    label: ref.label,
    external_id: ref.externalId,
    display_name: ref.displayName,
    summary: ref.summary,
    status: ref.status,
    url: ref.url,
    gone: ref.goneAt !== null,
    refreshed_at: ref.refreshedAt.toISOString(),
  }
}

/** A kind of reference the record's type takes: the values an agent passes to external_ref_add. */
export interface ExternalRefKindAnswer {
  readonly provider: string
  readonly object_type: string
  readonly label: string
  readonly limit: number | null
}

function kindAnswerOf(declaration: RecordExternalRefSummary): ExternalRefKindAnswer {
  return {
    provider: declaration.provider,
    object_type: declaration.objectType,
    label: declaration.label,
    limit: declaration.limit ?? null,
  }
}

/** A record's references and the kinds its type takes, as record_get shows them. */
export function externalRefsAnswerOf(refs: RecordExternalRefs): {
  readonly external_refs: readonly ExternalRefAnswer[]
  readonly external_ref_kinds: readonly ExternalRefKindAnswer[]
} {
  return {
    external_refs: refs.refs.map(externalRefAnswerOf),
    external_ref_kinds: refs.declared.map(kindAnswerOf),
  }
}

/** The service's argument names, as the reference tools call them. */
const EXTERNAL_REF_ARGUMENT_NAMES: Readonly<Record<string, string>> = {
  ...WRITE_ARGUMENT_NAMES,
  objectType: 'object_type',
  refId: 'ref_id',
}

/** A refused outcome of the external reference service. */
export interface ExternalRefRefused {
  readonly refusal: ExternalRefRefusal
  readonly issues: readonly RecordIssue[]
  /** Set only when the provider could not answer. */
  readonly unavailable: ExternalUnavailable | null
}

/**
 * The tool error for a refused reference change. `not_found` here may mean
 * the record or the reference, so it names both. A provider that could not
 * answer adds its own reason and message. Pure.
 */
export function externalRefRefusalText(refused: ExternalRefRefused): string {
  const text =
    refused.refusal === 'not_found' && refused.issues.length === 0
      ? 'not_found: No record or reference with those ids is available to this credential in this workspace. record_get lists the record’s external_refs.'
      : refusalText(refused.refusal, refused.issues, EXTERNAL_REF_ARGUMENT_NAMES)

  return refused.unavailable === null ? text : `${text} ${refused.unavailable.reason}: ${refused.unavailable.message}`
}
