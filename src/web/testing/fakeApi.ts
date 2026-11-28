import { vi } from 'vitest'

/**
 * A stand-in for the API in UI tests: `fetch` answers by method and path, and
 * every request is recorded. A request no handler matches fails the test's
 * request with an error, so a screen cannot quietly call something unexpected.
 *
 * Keyed by method and path rather than call order, because StrictMode runs
 * each screen's effects twice.
 */

export interface RecordedRequest {
  readonly method: string
  readonly path: string
  /** The parsed JSON body, or null when there was none. */
  readonly body: unknown
}

export type ApiHandler = (request: RecordedRequest) => Response | Promise<Response>

export interface FakeApi {
  readonly requests: RecordedRequest[]
  /** Requests with this method and path, in order. */
  readonly sent: (method: string, path: string) => readonly RecordedRequest[]
  /** Replaces or adds one handler. */
  readonly on: (method: string, path: string, handler: ApiHandler) => void
}

function parseBody(body: BodyInit | null | undefined): unknown {
  return typeof body === 'string' ? JSON.parse(body) : null
}

/** Stubs `fetch` with `handlers`, keyed as "GET /v1/path". Undo with `vi.unstubAllGlobals()`. */
export function stubApi(handlers: Readonly<Record<string, ApiHandler>>): FakeApi {
  const table = new Map(Object.entries(handlers))
  const requests: RecordedRequest[] = []

  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const path = input instanceof Request ? new URL(input.url).pathname : input.toString().split('?')[0] ?? ''
      const method = (init?.method ?? 'GET').toUpperCase()
      const request = { method, path, body: parseBody(init?.body) }
      requests.push(request)
      const handler = table.get(`${method} ${path}`)

      return handler === undefined ? Promise.reject(new Error(`Unexpected request in a test: ${method} ${path}`)) : Promise.resolve(handler(request))
    }),
  )

  return {
    requests,
    sent: (method, path) => requests.filter((request) => request.method === method && request.path === path),
    on: (method, path, handler) => table.set(`${method} ${path}`, handler),
  }
}

/** An empty 204 answer. */
export function noContent(): Response {
  return new Response(null, { status: 204 })
}

/** A refusal, as the API sends it. */
export function refusal(status: number, error: string): Response {
  return Response.json({ error }, { status })
}
