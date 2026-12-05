/**
 * How many Kelpie searches one Lumen workspace may make in a minute (VEL-558,
 * ADR-0026 "Search"). The picker searches as a person types, and every
 * workspace shares one Kelpie key, so a budget keeps Lumen well under
 * Kelpie's documented 600 requests a minute per key.
 *
 * A fixed one-minute window, counted in process memory, like the request
 * limits in `rateLimit/credentialLimiter.ts`: right for one server instance,
 * and lost on restart. Windows are aligned to the clock, so every count
 * expires at once, and the first search in a new window drops the old ones.
 * The window never moves backwards, so a clock that steps back cannot reset
 * a count. A refused search adds nothing to the count.
 */

/** Kelpie searches per Lumen workspace per window. */
export const KELPIE_SEARCHES_PER_MINUTE = 120

export const SEARCH_BUDGET_WINDOW_MS = 60_000

export interface SearchBudget {
  /** Counts one search for the workspace and answers true, or answers false when the workspace has used its budget in this window. */
  readonly take: (workspaceId: string) => boolean
}

export interface SearchBudgetOptions {
  /** Searches allowed per workspace in one window. */
  readonly perWindow: number
  /** Milliseconds since the epoch. A monotonic clock in production (server.ts); tests pass a fake one. */
  readonly now: () => number
  /** SEARCH_BUDGET_WINDOW_MS unless a test passes another. */
  readonly windowMs?: number
}

/** Builds a budget. Throws for a window or allowance that is not a positive whole number. */
export function createSearchBudget(options: SearchBudgetOptions): SearchBudget {
  const windowMs = options.windowMs ?? SEARCH_BUDGET_WINDOW_MS

  if (!Number.isInteger(windowMs) || windowMs <= 0) {
    throw new Error(`The search budget window must be a positive whole number of milliseconds, not ${windowMs}`)
  }

  if (!Number.isInteger(options.perWindow) || options.perWindow <= 0) {
    throw new Error(`The search budget must allow a positive whole number of searches, not ${options.perWindow}`)
  }

  const counts = new Map<string, number>()
  let currentWindow = Number.NEGATIVE_INFINITY

  return {
    take(workspaceId) {
      const now = options.now()
      const windowStart = now - (now % windowMs)

      if (windowStart > currentWindow) {
        counts.clear()
        currentWindow = windowStart
      }

      const used = counts.get(workspaceId) ?? 0

      if (used >= options.perWindow) {
        return false
      }

      counts.set(workspaceId, used + 1)
      return true
    },
  }
}
