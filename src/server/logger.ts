import type { LogLevel } from './config.ts'

/**
 * A small structured logger: one JSON object per line.
 *
 * It takes its output stream as an argument so tests can capture or silence
 * it. A real logging library can replace it once there is a hosting decision
 * (VEL-511) and a log destination to target.
 */

export type LogFields = Readonly<Record<string, string | number | boolean | null>>

export interface Logger {
  readonly debug: (message: string, fields?: LogFields) => void
  readonly info: (message: string, fields?: LogFields) => void
  readonly warn: (message: string, fields?: LogFields) => void
  readonly error: (message: string, fields?: LogFields) => void
}

export interface LogSink {
  readonly write: (line: string) => void
}

const SEVERITY: Readonly<Record<LogLevel, number>> = { debug: 10, info: 20, warn: 30, error: 40 }

export function createLogger(level: LogLevel, sink: LogSink): Logger {
  const threshold = SEVERITY[level]

  const log =
    (entryLevel: LogLevel) =>
    (message: string, fields: LogFields = {}): void => {
      if (SEVERITY[entryLevel] < threshold) {
        return
      }

      sink.write(`${JSON.stringify({ time: new Date().toISOString(), level: entryLevel, message, ...fields })}\n`)
    }

  return { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') }
}

/** Writes to standard output. The entry points use this; tests pass their own sink. */
export const stdoutSink: LogSink = { write: (line) => process.stdout.write(line) }
