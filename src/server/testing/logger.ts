import { createLogger } from '../logger.ts'
import type { Logger } from '../logger.ts'

/** A logger that records lines instead of printing them, so tests can assert on them. */
export function createRecordingLogger(): { readonly logger: Logger; readonly lines: string[] } {
  const lines: string[] = []
  return { logger: createLogger('debug', { write: (line) => lines.push(line) }), lines }
}

/** A logger that drops everything. */
export const silentLogger: Logger = createLogger('error', { write: () => undefined })
