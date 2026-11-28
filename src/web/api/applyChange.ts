import { refusalMessage } from './refusalMessages.ts'
import { messageOf } from './request.ts'
import type { ApiResult } from './request.ts'

/** A change either worked, or failed with a message to show. */
export type ChangeOutcome<Value> = { readonly kind: 'ok'; readonly value: Value } | { readonly kind: 'failed'; readonly message: string }

/**
 * Sends one change and turns any answer into something a screen can show: a
 * refusal becomes its readable message, and an unexpected failure its error.
 */
export async function applyChange<Value>(call: () => Promise<ApiResult<Value>>): Promise<ChangeOutcome<Value>> {
  try {
    const result = await call()

    return result.kind === 'ok' ? { kind: 'ok', value: result.value } : { kind: 'failed', message: refusalMessage(result.error) }
  } catch (error: unknown) {
    return { kind: 'failed', message: messageOf(error) }
  }
}
