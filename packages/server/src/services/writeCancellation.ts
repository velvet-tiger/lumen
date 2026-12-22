/**
 * Cancelling a write before it commits (VEL-545, ADR-0016, ADR-0018).
 *
 * A write may take an `AbortSignal`, such as an MCP request's: it aborts when
 * the client has gone or the exchange ran past its deadline, and nobody will
 * read the answer. The write checks the signal inside its transaction, after
 * its last statement and immediately before it commits. An aborted signal
 * rolls the whole transaction back, so nothing is written: no row, no
 * revision, no audit entry, no idempotency key. The write answers
 * `cancelled`.
 *
 * A signal that aborts after the check cannot stop the commit. That window is
 * the commit itself; an idempotency key covers a retry after it.
 */

/** What a write may be given besides its input. */
export interface WriteOptions {
  readonly signal?: AbortSignal | undefined
}

/** Thrown inside a write's transaction to roll it back. Caught by `runCancellable`; never leaves a service. */
export class WriteCancelledError extends Error {
  override readonly name = 'WriteCancelledError'
}

/** Call inside the transaction, after the last write and before returning. Throws, rolling back, when the signal has aborted. */
export function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw new WriteCancelledError('The write was cancelled before it committed')
  }
}

/** Runs a write whose transaction calls `throwIfCancelled`, turning a cancellation into `onCancelled`'s answer. Anything else is thrown. */
export async function runCancellable<Value>(write: () => Promise<Value>, onCancelled: () => Value): Promise<Value> {
  try {
    return await write()
  } catch (error: unknown) {
    if (!(error instanceof WriteCancelledError)) {
      throw error
    }

    return onCancelled()
  }
}
