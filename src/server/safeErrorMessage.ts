import { DrizzleQueryError } from 'drizzle-orm'

/**
 * An error's message, made safe to log.
 *
 * Drizzle's query errors put the whole statement and its parameters in the
 * message. For auth tables those parameters include session tokens and
 * addresses. So for a query error only the database's own reason is kept,
 * never the statement or its values.
 *
 * Better Auth 1.7.28 wraps some database failures in its own APIError, with
 * the Drizzle error as `cause` (for example "Failed to get session", and
 * "Unable to create verification" when sign-in state cannot be stored). The
 * cause chain is walked, so a wrapped query error is treated the same way.
 * Causes are never printed whole; only a query error's reason is added.
 *
 * Any message is cut to a fixed length, so one long value cannot flood the
 * log.
 */

export const MAX_LOGGED_MESSAGE_LENGTH = 300

/** How far down a cause chain to look. Guards against a chain that loops. */
const MAX_CAUSE_DEPTH = 8

function truncate(text: string): string {
  return text.length <= MAX_LOGGED_MESSAGE_LENGTH ? text : `${text.slice(0, MAX_LOGGED_MESSAGE_LENGTH)}… (truncated)`
}

function queryErrorReason(error: DrizzleQueryError): string {
  return error.cause instanceof Error ? error.cause.message : 'no reason given'
}

/** The first DrizzleQueryError in `error`'s cause chain, starting with `error` itself. */
function findQueryError(error: Error): DrizzleQueryError | null {
  let current: unknown = error

  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth += 1) {
    if (current instanceof DrizzleQueryError) {
      return current
    }

    current = current.cause
  }

  return null
}

export function safeErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) {
    return truncate(typeof error === 'string' ? error : `[${typeof error} thrown]`)
  }

  const queryError = findQueryError(error)

  if (queryError === error) {
    return truncate(`DrizzleQueryError: a database query failed: ${queryErrorReason(queryError)}`)
  }

  if (queryError !== null) {
    // The wrapper's own message is the library's text, not the query's.
    return truncate(`${error.name}: ${error.message} (a database query failed: ${queryErrorReason(queryError)})`)
  }

  return truncate(`${error.name}: ${error.message}`)
}
