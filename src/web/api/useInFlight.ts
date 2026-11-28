import { useCallback, useRef, useState } from 'react'

/**
 * Lets one change run at a time on a screen. `run` ignores a second call
 * while one is in flight, such as a double click, and `busy` names the thing
 * being changed so its control can show it. A ref, as well as state, so a
 * second event in the same frame sees the first before React re-renders.
 */
export function useInFlight(): { readonly busy: string | null; readonly run: (id: string, change: () => Promise<void>) => Promise<void> } {
  const [busy, setBusy] = useState<string | null>(null)
  const running = useRef(false)

  const run = useCallback(async (id: string, change: () => Promise<void>): Promise<void> => {
    if (running.current) {
      return
    }

    running.current = true
    setBusy(id)

    try {
      await change()
    } finally {
      running.current = false
      setBusy(null)
    }
  }, [])

  return { busy, run }
}
