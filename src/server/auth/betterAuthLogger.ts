import type { Logger } from '../logger.ts'

/**
 * Sends Better Auth's own log lines through Lumen's structured logger, so they
 * reach the same stream in the same JSON shape.
 *
 * Better Auth passes extra arguments of any shape, sometimes whole request or
 * token objects. Only error messages and plain values are kept. Objects are
 * dropped, so a token inside one cannot reach the log.
 */

type BetterAuthLogLevel = 'debug' | 'info' | 'warn' | 'error'

function describe(argument: unknown): string {
  if (argument instanceof Error) {
    return `${argument.name}: ${argument.message}`
  }

  if (typeof argument === 'string' || typeof argument === 'number' || typeof argument === 'boolean') {
    return String(argument)
  }

  return argument === null || argument === undefined ? String(argument) : `[${typeof argument} omitted]`
}

export function createBetterAuthLogger(logger: Logger) {
  return {
    log: (level: BetterAuthLogLevel, message: string, ...details: readonly unknown[]): void => {
      const fields = details.length === 0 ? {} : { detail: details.map(describe).join('; ') }
      logger[level](`better-auth: ${message}`, fields)
    },
  }
}
