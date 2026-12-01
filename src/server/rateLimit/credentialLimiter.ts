/**
 * Request limits per credential (LIT-43), so one runaway agent or script
 * cannot flood Lumen while every other credential carries on.
 *
 * A fixed one-minute window, counted in process memory. Right for one server
 * instance, and lost on restart, like Better Auth's sign-in limits
 * (`SIGN_IN_LIMITS` in auth/createAuth.ts). Several instances would each
 * count separately.
 *
 * Each credential has two limits. Every request counts against its `request`
 * limit. A write also counts against its tighter `write` limit. The caller
 * takes the request first and the write only when the request was allowed, so:
 *
 * - a request refused by the request limit counts no write;
 * - a write refused by the write limit has already counted as a request. That
 *   only brings the request limit closer for a caller already over its writes,
 *   which is acceptable.
 *
 * A refused request does not add to the count. So when the window rolls over,
 * a credential starts again from nothing, however much it was refused.
 *
 * This module only counts and decides. Answering 429, the log line and the
 * audit entry are in `rateLimitRefusal.ts`.
 */

/** The kinds of credential counted. Each id is counted separately from the others. */
export type CredentialKind =
  /** A person's API key, by key id. */
  | 'api_key'
  /** A signed-in person, by account id. All their sessions share one count. */
  | 'account'
  /**
   * An OAuth grant, by grant id.
   * TODO(LIT-44): nothing produces this kind yet. Wire it where an OAuth access
   * token is verified (mcp/mcpCredential.ts) once grants exist.
   */
  | 'oauth_grant'

export type LimitKind = 'request' | 'write'

export interface Credential {
  readonly kind: CredentialKind
  readonly id: string
}

/** How many requests, and how many of them writes, one credential may make in one window. */
export interface CredentialLimits {
  readonly requests: number
  readonly writes: number
}

export type CredentialLimitTable = Readonly<Record<CredentialKind, CredentialLimits>>

export const RATE_LIMIT_WINDOW_MS = 60_000

const API_KEY_LIMITS = { requests: 120, writes: 30 } as const satisfies CredentialLimits

/**
 * Production limits, per credential per minute. A key is an agent or a
 * script, so it gets less than a person clicking through the UI, whose
 * screens make several reads per page.
 */
export const CREDENTIAL_RATE_LIMITS = {
  api_key: API_KEY_LIMITS,
  account: { requests: 600, writes: 120 },
  // The same agent-shaped caller as a key, so the same limits.
  oauth_grant: API_KEY_LIMITS,
} as const satisfies CredentialLimitTable

export type LimitDecision =
  | { readonly kind: 'allowed' }
  | {
      readonly kind: 'refused'
      readonly limit: LimitKind
      /** Whole seconds until the window rolls over: rounded up, and never less than 1. */
      readonly retryAfterSeconds: number
      /** True for the first refusal of this credential and limit in this window, and only then. */
      readonly firstRefusalInWindow: boolean
    }

export interface CredentialLimiter {
  /** Counts one request, or one write, against `credential`, unless it is over the limit. */
  readonly take: (credential: Credential, limit: LimitKind) => LimitDecision
}

export interface CredentialLimiterOptions {
  readonly limits: CredentialLimitTable
  /** Milliseconds since the epoch. A monotonic clock in production (server.ts); tests pass a fake one. */
  readonly now: () => number
  /** `RATE_LIMIT_WINDOW_MS` unless a test passes another. */
  readonly windowMs?: number
}

interface Counter {
  readonly windowStart: number
  count: number
  refused: boolean
}

function limitFor(limits: CredentialLimits, limit: LimitKind): number {
  return limit === 'request' ? limits.requests : limits.writes
}

/** A limiter and the number of counters it holds, which only tests read. */
export interface InspectableLimiter {
  readonly limiter: CredentialLimiter
  readonly trackedCounters: () => number
}

/**
 * Windows are aligned to the clock (`now - now % windowMs`), so every counter
 * in one window expires at the same moment. That lets the limiter drop every
 * expired counter in one pass, the first time it is used in a new window,
 * which keeps memory to the credentials active in one window.
 *
 * The window never moves backwards. If the system clock steps back, the
 * limiter stays in the latest window it has seen, so a clock change cannot
 * reset a credential's counts.
 */
function buildLimiter(options: CredentialLimiterOptions): InspectableLimiter {
  const windowMs = options.windowMs ?? RATE_LIMIT_WINDOW_MS

  if (!Number.isInteger(windowMs) || windowMs <= 0) {
    throw new Error(`The rate limit window must be a positive whole number of milliseconds, not ${windowMs}`)
  }

  const counters = new Map<string, Counter>()
  let currentWindow = Number.NEGATIVE_INFINITY

  const enterWindow = (windowStart: number): void => {
    if (windowStart <= currentWindow) {
      return
    }

    for (const [key, counter] of counters) {
      if (counter.windowStart !== windowStart) {
        counters.delete(key)
      }
    }

    currentWindow = windowStart
  }

  const take = (credential: Credential, limit: LimitKind): LimitDecision => {
    const now = options.now()
    enterWindow(now - (now % windowMs))
    const windowStart = currentWindow

    // JSON keeps the parts apart whatever an id holds.
    const key = JSON.stringify([credential.kind, credential.id, limit])
    const counter = counters.get(key) ?? { windowStart, count: 0, refused: false }
    counters.set(key, counter)

    if (counter.count < limitFor(options.limits[credential.kind], limit)) {
      counter.count += 1
      return { kind: 'allowed' }
    }

    const firstRefusalInWindow = !counter.refused
    counter.refused = true
    // After the clock steps back, the end of the window can be further off
    // than one window. A caller is never told to wait longer than that.
    const untilWindowEnds = Math.min(windowStart + windowMs - now, windowMs)

    return {
      kind: 'refused',
      limit,
      retryAfterSeconds: Math.max(1, Math.ceil(untilWindowEnds / 1000)),
      firstRefusalInWindow,
    }
  }

  return { limiter: { take }, trackedCounters: () => counters.size }
}

/** Builds a limiter. See `buildLimiter` for how windows work. */
export function createCredentialLimiter(options: CredentialLimiterOptions): CredentialLimiter {
  return buildLimiter(options).limiter
}

/**
 * For tests only: a limiter, and how many counters it holds, to show that
 * expired windows are dropped. Production code gets a `CredentialLimiter`,
 * which has no such count.
 */
export function createInspectableCredentialLimiter(options: CredentialLimiterOptions): InspectableLimiter {
  return buildLimiter(options)
}
