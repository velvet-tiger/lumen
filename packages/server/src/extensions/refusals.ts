import { LINK_REFUSAL_STATUSES, RECORD_REFUSAL_STATUSES, SEARCH_REFUSAL_STATUSES } from '../routes/refusalStatuses.ts'

/**
 * The refusal codes core gives an extension's operations (VEL-762, ADR-0033):
 * every code of the services an extension may call, with the status their own
 * routes answer, and `conflict`. An operation may answer any of these, so it
 * can pass a service's refusal on. It declares every other code it uses.
 */
export const CORE_REFUSAL_STATUSES = {
  ...SEARCH_REFUSAL_STATUSES,
  ...LINK_REFUSAL_STATUSES,
  ...RECORD_REFUSAL_STATUSES,
  conflict: 409,
} as const

export type CoreRefusal = keyof typeof CORE_REFUSAL_STATUSES

export function isCoreRefusal(code: string): code is CoreRefusal {
  return Object.hasOwn(CORE_REFUSAL_STATUSES, code)
}

/**
 * Other codes a route or `/mcp` answers with around an operation. An operation
 * may not use one for something else.
 */
export const ROUTE_ERROR_CODES = [
  'invalid_request',
  'unauthenticated',
  'forbidden_origin',
  'rate_limited',
  'insufficient_scope',
  'method_not_allowed',
  'timeout',
  'client_closed_request',
  'internal_error',
] as const
