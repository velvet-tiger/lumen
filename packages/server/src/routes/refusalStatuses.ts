import type { LinkRefusal } from '../services/links.ts'
import type { RecordRefusal } from '../services/records.ts'
import type { SearchRefusal } from '../services/search.ts'

/**
 * The HTTP status for each refusal of the record, link and search services.
 * Their routes answer with these, and so does an instance's operation that
 * passes one on (`extensions/refusals.ts`), so a code means one thing. The UI
 * has a message for each, which `refusalMessages.test.ts` checks.
 */

export const RECORD_REFUSAL_STATUSES = {
  not_found: 404,
  forbidden: 403,
  invalid_input: 400,
  unknown_type: 422,
  invalid_title: 400,
  invalid_slug: 400,
  slug_required: 422,
  slug_taken: 409,
  invalid_status: 422,
  classification_required: 422,
  classification_not_allowed: 422,
  owner_required: 422,
  invalid_classification: 400,
  invalid_owner: 422,
  // Hard delete only, which has no route here.
  owner_in_use: 409,
  email_taken: 409,
  manager_invalid: 422,
  manager_cycle: 422,
  // Hard delete only, which has no route here.
  manager_in_use: 409,
  // Hard delete only, which has no route here.
  person_field_in_use: 409,
  classification_fixed: 422,
  too_large: 413,
  invalid_fields: 422,
  invalid_review_by: 400,
  tag_invalid: 422,
  archived: 409,
  already_archived: 409,
  not_archived: 409,
  invalid_cursor: 400,
  body_required: 422,
  invalid_parent: 422,
  // Hard delete only, which has no route here.
  page_has_children: 409,
  provenance_required: 422,
  no_change: 409,
  // A revert to a revision whose content a platform admin removed (VEL-578, ADR-0021).
  revision_redacted: 409,
  // Only a write given an abort signal can be cancelled. The routes pass none yet, so this is unused here.
  cancelled: 408,
  // Only a create with an idempotency key, which the routes do not take yet (VEL-531).
  idempotency_key_reused: 422,
} as const satisfies Record<RecordRefusal, number>

export const LINK_REFUSAL_STATUSES = {
  not_found: 404,
  forbidden: 403,
  invalid_input: 400,
  unknown_link_kind: 422,
  link_exists: 409,
  link_limit_reached: 409,
  self_link: 422,
  archived: 409,
  provenance_required: 422,
  // Only a write given an abort signal can be cancelled. The routes pass none yet, so this is unused here.
  cancelled: 408,
} as const satisfies Record<LinkRefusal, number>

export const SEARCH_REFUSAL_STATUSES = {
  not_found: 404,
  invalid_input: 400,
  invalid_status: 422,
  invalid_cursor: 400,
  tag_invalid: 422,
} as const satisfies Record<SearchRefusal, number>
