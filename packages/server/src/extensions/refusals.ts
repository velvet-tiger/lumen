/**
 * The refusal codes core gives an extension's operations (VEL-762, ADR-0033).
 * An operation may answer any of these, and declares every other code it uses.
 */
export const CORE_REFUSAL_STATUSES = {
  not_found: 404,
  forbidden: 403,
  invalid_input: 400,
  conflict: 409,
  provenance_required: 422,
  cancelled: 408,
} as const

export type CoreRefusal = keyof typeof CORE_REFUSAL_STATUSES

export function isCoreRefusal(code: string): code is CoreRefusal {
  return Object.hasOwn(CORE_REFUSAL_STATUSES, code)
}

/** Codes a route or `/mcp` answers with before an operation runs. An operation may not use one for something else. */
export const ROUTE_ERROR_CODES = [
  'invalid_request',
  'too_large',
  'unauthenticated',
  'forbidden_origin',
  'rate_limited',
  'insufficient_scope',
  'method_not_allowed',
  'timeout',
  'client_closed_request',
  'internal_error',
] as const
