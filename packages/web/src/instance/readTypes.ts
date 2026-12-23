/**
 * What a call or a read gives an instance's own screens and panels (ADR-0034).
 * Public API, so declared here and not taken from `api/`. TypeScript fails in
 * `callLumen.ts` or `ReadStatus.tsx` when core's own types no longer fit.
 */

/** What one request came to. A refusal is an answer. A server error or no connection throws. */
export type LumenResult<Value> =
  | { readonly kind: 'ok'; readonly status: number; readonly value: Value }
  /** `error` is the refusal's code. `body` is the whole answer, for a route that says more than its code. */
  | { readonly kind: 'refused'; readonly status: number; readonly error: string; readonly body?: unknown }

/** Where one read has got to. */
export type ReadState<Value> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'refused'; readonly status: number; readonly error: string }
  | { readonly kind: 'loaded'; readonly value: Value }
