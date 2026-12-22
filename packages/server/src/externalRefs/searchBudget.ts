/**
 * How many searches one Lumen workspace may make of one provider in a minute
 * (VEL-558, ADR-0026 "Search"). The picker searches as a person types, and
 * everyone in a workspace shares one key to the outside system, so a budget
 * keeps Lumen well under Kelpie's documented 600 requests a minute per key.
 * Each provider has a budget of its own. An instance's provider has the same
 * limits as Kelpie (VEL-763).
 *
 * A fixed one-minute window, counted in process memory, like the request
 * limits in `rateLimit/credentialLimiter.ts`: right for one server instance,
 * and lost on restart. Windows are aligned to the clock, so every count
 * expires at once, and the first search in a new window drops the old ones.
 * The window never moves backwards, so a clock that steps back cannot reset
 * a count. A refused search adds nothing to either count.
 *
 * Each caller also has a share of its workspace's budget, so one person
 * cannot use it all and block the picker for everyone else in the
 * workspace. A caller is the person who makes the request: their sessions,
 * API keys and OAuth connections all draw on one share, because a person may
 * hold any number of keys. A search over the caller's share spends nothing
 * from the workspace's budget.
 */

/** Searches of one provider per Lumen workspace per window. */
export const SEARCHES_PER_MINUTE = 120

/** Searches of one provider per caller per workspace per window: a third of the workspace's budget. */
export const SEARCHES_PER_CALLER_PER_MINUTE = 40

export const SEARCH_BUDGET_WINDOW_MS = 60_000

export interface SearchBudget {
  /**
   * Counts one search for the workspace and the caller and answers true, or
   * answers false, counting nothing, when either has used its allowance in
   * this window. `callerKey` names the person who searches.
   */
  readonly take: (workspaceId: string, callerKey: string) => boolean
}

export interface SearchBudgetOptions {
  /** Searches allowed per workspace in one window. */
  readonly perWindow: number
  /** Searches allowed per caller, within its workspace's, in one window. */
  readonly perCallerPerWindow: number
  /** Milliseconds since the epoch. A monotonic clock in production; tests pass a fake one. */
  readonly now: () => number
  /** SEARCH_BUDGET_WINDOW_MS unless a test passes another. */
  readonly windowMs?: number
}

/** Builds a budget. Throws for a window or allowance that is not a positive whole number, or a caller's share larger than the workspace's. */
export function createSearchBudget(options: SearchBudgetOptions): SearchBudget {
  const windowMs = options.windowMs ?? SEARCH_BUDGET_WINDOW_MS

  if (!Number.isInteger(windowMs) || windowMs <= 0) {
    throw new Error(`The search budget window must be a positive whole number of milliseconds, not ${windowMs}`)
  }

  if (!Number.isInteger(options.perWindow) || options.perWindow <= 0) {
    throw new Error(`The search budget must allow a positive whole number of searches, not ${options.perWindow}`)
  }

  if (!Number.isInteger(options.perCallerPerWindow) || options.perCallerPerWindow <= 0 || options.perCallerPerWindow > options.perWindow) {
    throw new Error(`A caller's share of the search budget must be a positive whole number no larger than ${options.perWindow}, not ${options.perCallerPerWindow}`)
  }

  const counts = new Map<string, number>()
  const callerCounts = new Map<string, number>()
  let currentWindow = Number.NEGATIVE_INFINITY

  return {
    take(workspaceId, callerKey) {
      const now = options.now()
      const windowStart = now - (now % windowMs)

      if (windowStart > currentWindow) {
        counts.clear()
        callerCounts.clear()
        currentWindow = windowStart
      }

      // JSON keeps the parts apart whatever an id holds.
      const callerCountKey = JSON.stringify([workspaceId, callerKey])
      const used = counts.get(workspaceId) ?? 0
      const callerUsed = callerCounts.get(callerCountKey) ?? 0

      if (used >= options.perWindow || callerUsed >= options.perCallerPerWindow) {
        return false
      }

      counts.set(workspaceId, used + 1)
      callerCounts.set(callerCountKey, callerUsed + 1)
      return true
    },
  }
}

/** A monotonic clock, as for the request limits: a wall-clock jump cannot hold a search budget or a cache entry in the future. */
export const monotonicNow = (): number => performance.timeOrigin + performance.now()

/** The budget one provider gets in the server. */
export function createProviderSearchBudget(): SearchBudget {
  return createSearchBudget({ perWindow: SEARCHES_PER_MINUTE, perCallerPerWindow: SEARCHES_PER_CALLER_PER_MINUTE, now: monotonicNow })
}
