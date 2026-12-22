import { APIError, BASE_ERROR_CODES } from 'better-auth'
import { DrizzleQueryError } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { MAX_LOGGED_MESSAGE_LENGTH, safeErrorMessage } from '../safeErrorMessage.ts'
import { createRecordingLogger } from '../testing/logger.ts'
import { createBetterAuthLogger } from './betterAuthLogger.ts'

const entrySchema = z.object({ level: z.string(), message: z.string(), detail: z.string().optional() })

function logOnce(...details: readonly unknown[]): z.infer<typeof entrySchema> {
  const { logger, lines } = createRecordingLogger()
  createBetterAuthLogger(logger).log('error', 'something happened', ...details)
  const [line] = lines

  if (line === undefined) {
    throw new Error('Nothing was logged')
  }

  return entrySchema.parse(JSON.parse(line))
}

describe('createBetterAuthLogger', () => {
  it('logs the message at the same level, with no detail when there is none', () => {
    const entry = logOnce()

    expect(entry).toMatchObject({ level: 'error', message: 'better-auth: something happened' })
    expect(entry.detail).toBeUndefined()
  })

  it('keeps plain values and error messages', () => {
    expect(logOnce('a string', 42, true, new TypeError('bad thing')).detail).toBe('a string; 42; true; TypeError: bad thing')
  })

  it('drops objects, so a token inside one never reaches the log', () => {
    const detail = logOnce({ accessToken: 'secret-test-token' }, ['secret-test-token']).detail

    expect(detail).toBe('[object omitted]; [object omitted]')
  })

  it('cuts a long string to a fixed length', () => {
    const detail = logOnce('x'.repeat(1_000)).detail ?? ''

    expect(detail.length).toBeLessThan(MAX_LOGGED_MESSAGE_LENGTH + 20)
    expect(detail).toContain('(truncated)')
  })

  it("keeps a failed query's reason but not its statement or parameters", () => {
    const error = new DrizzleQueryError('insert into "session" values ($1)', ['session-token-value'], new Error('duplicate key'))
    const detail = logOnce(error).detail ?? ''

    expect(detail).toContain('duplicate key')
    expect(detail).not.toContain('session-token-value')
    expect(detail).not.toContain('insert into')
  })
})

describe('safeErrorMessage', () => {
  const queryError = new DrizzleQueryError(
    'select * from "session" where "token" = $1',
    ['session-token-value', 'person@example.com'],
    new Error('connection terminated'),
  )

  it("keeps the reason of a query error that Better Auth wrapped as the cause, but not its statement or parameters", () => {
    // How Better Auth 1.7.28 reports a failed session read (api/routes/session.mjs).
    const wrapped = APIError.from('INTERNAL_SERVER_ERROR', BASE_ERROR_CODES.FAILED_TO_GET_SESSION, { cause: queryError })

    const message = safeErrorMessage(wrapped)

    expect(message).toContain('APIError')
    expect(message).toContain('connection terminated')
    expect(message).not.toContain('session-token-value')
    expect(message).not.toContain('person@example.com')
    expect(message).not.toContain('select *')
  })

  it('finds a query error further down the cause chain', () => {
    const deep = new Error('outer', { cause: new Error('middle', { cause: queryError }) })

    expect(safeErrorMessage(deep)).toBe('Error: outer (a database query failed: connection terminated)')
  })

  it('stops on a cause chain that loops', () => {
    const looping = new Error('loop')
    looping.cause = looping

    expect(safeErrorMessage(looping)).toBe('Error: loop')
  })

  it('logs a wrapped query error through the Better Auth logger without its parameters', () => {
    const detail = logOnce(new Error('Unable to create verification', { cause: queryError })).detail ?? ''

    expect(detail).toContain('connection terminated')
    expect(detail).not.toContain('session-token-value')
  })

  it('describes things that are not errors without showing them', () => {
    expect(safeErrorMessage({ token: 'x' })).toBe('[object thrown]')
    expect(safeErrorMessage('plain text')).toBe('plain text')
  })
})
