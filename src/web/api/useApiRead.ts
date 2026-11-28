import { useCallback, useEffect, useRef, useState } from 'react'

import { messageOf } from './request.ts'
import type { ApiResult } from './request.ts'

/** Where one read from the API has got to. */
export type ReadState<Value> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'refused'; readonly status: number; readonly error: string }
  | { readonly kind: 'loaded'; readonly value: Value }

/** A state, and the key it was read for. */
type KeyedState<Value> = { readonly key: string; readonly state: ReadState<Value> }

const LOADING = { kind: 'loading' } as const

/**
 * Reads from the API when the screen opens, again whenever `key` changes, and
 * again on `reload()`. A read still in flight when the next starts is
 * aborted, so an old answer never replaces a newer one.
 *
 * A new `key` means a different thing is being read, such as another
 * workspace, so the state goes back to loading at once: the old thing's
 * value is never shown under the new key. `reload` keeps the current value
 * on screen until the new one arrives, so a list does not flash empty after
 * each change.
 */
export function useApiRead<Value>(
  load: (signal: AbortSignal) => Promise<ApiResult<Value>>,
  key: string,
): { readonly state: ReadState<Value>; readonly reload: () => void } {
  const [stored, setStored] = useState<KeyedState<Value>>({ key, state: LOADING })
  const [attempt, setAttempt] = useState(0)
  // The latest `load`, so callers need not memoise it. Updated in an effect,
  // which runs before the read below because it is declared first.
  const latestLoad = useRef(load)

  useEffect(() => {
    latestLoad.current = load
  })

  useEffect(() => {
    const controller = new AbortController()

    latestLoad.current(controller.signal).then(
      (result) => {
        if (controller.signal.aborted) {
          return
        }

        setStored({
          key,
          state: result.kind === 'ok' ? { kind: 'loaded', value: result.value } : { kind: 'refused', status: result.status, error: result.error },
        })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setStored({ key, state: { kind: 'failed', message: messageOf(error) } })
        }
      },
    )

    return () => controller.abort()
  }, [key, attempt])

  const reload = useCallback(() => setAttempt((previous) => previous + 1), [])

  return { state: stored.key === key ? stored.state : LOADING, reload }
}
