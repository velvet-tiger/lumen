import { DrizzleQueryError } from 'drizzle-orm'

/**
 * An error's message, made safe to log.
 *
 * Drizzle's query errors put the whole statement and its parameters in the
 * message. For auth tables those parameters include session tokens and
 * addresses. So for a query error only the database's own reason is kept,
 * never the statement or its values. Any message is cut to a fixed length,
 * so one long value cannot flood the log.
 */

export const MAX_LOGGED_MESSAGE_LENGTH = 300

function truncate(text: string): string {
  return text.length <= MAX_LOGGED_MESSAGE_LENGTH ? text : `${text.slice(0, MAX_LOGGED_MESSAGE_LENGTH)}… (truncated)`
}

export function safeErrorMessage(error: unknown): string {
  if (error instanceof DrizzleQueryError) {
    const reason = error.cause instanceof Error ? error.cause.message : 'no reason given'
    return truncate(`DrizzleQueryError: a database query failed: ${reason}`)
  }

  if (error instanceof Error) {
    return truncate(`${error.name}: ${error.message}`)
  }

  return truncate(typeof error === 'string' ? error : `[${typeof error} thrown]`)
}
