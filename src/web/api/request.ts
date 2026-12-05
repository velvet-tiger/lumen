import { z } from 'zod'

/**
 * Calls Lumen's own API from the UI: the same routes an agent uses (plan
 * §7). The session cookie goes with every request, and the browser adds the
 * Origin header the server checks on changes.
 *
 * A refusal the server explains, such as 409 `last_owner`, comes back as a
 * value the screen can show. Anything else, such as a 500 or an answer in an
 * unexpected shape, throws.
 */

export type ApiResult<Value> =
  | { readonly kind: 'ok'; readonly status: number; readonly value: Value }
  /** `body` is the whole refusal as sent, for a route that says more than its code, such as 409 `stale` with the current record. */
  | { readonly kind: 'refused'; readonly status: number; readonly error: string; readonly body?: unknown }

export interface ApiRequest {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  readonly url: string
  readonly body?: object
  /** A multipart body, such as a file upload. The browser sets its content type. Not with `body`. */
  readonly form?: FormData
  /** Extra headers, such as `If-Match`. */
  readonly headers?: Readonly<Record<string, string>>
  readonly signal?: AbortSignal
}

/** Thrown when the API answers in a way the UI cannot use. */
export class ApiRequestError extends Error {
  override readonly name = 'ApiRequestError'
}

const refusalSchema = z.object({ error: z.string().min(1).max(100) })

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch (error: unknown) {
    // Only a body that is not JSON is expected here.
    if (!(error instanceof SyntaxError)) {
      throw error
    }

    return null
  }
}

/**
 * Sends one request. `schema` checks a successful body; pass null for a
 * route that answers 204 with none.
 */
export async function callApi<Value>(request: ApiRequest, schema: z.ZodType<Value> | null): Promise<ApiResult<Value | null>> {
  if (request.body !== undefined && request.form !== undefined) {
    throw new ApiRequestError(`${request.method} ${request.url}: a request takes a JSON body or a form, not both.`)
  }

  const response = await fetch(request.url, {
    method: request.method,
    credentials: 'same-origin',
    headers: {
      ...request.headers,
      accept: 'application/json',
      ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    ...(request.form === undefined ? {} : { body: request.form }),
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  })

  if (response.status >= 500) {
    throw new ApiRequestError(`${request.method} ${request.url} failed: the server answered ${response.status}.`)
  }

  if (!response.ok) {
    const body = await readJson(response)
    const refusal = refusalSchema.safeParse(body)

    if (!refusal.success) {
      throw new ApiRequestError(`${request.method} ${request.url} was refused with ${response.status} and no reason.`)
    }

    return { kind: 'refused', status: response.status, error: refusal.data.error, body }
  }

  if (schema === null) {
    return { kind: 'ok', status: response.status, value: null }
  }

  const parsed = schema.safeParse(await readJson(response))

  if (!parsed.success) {
    throw new ApiRequestError(`${request.method} ${request.url} returned an unexpected body.`)
  }

  return { kind: 'ok', status: response.status, value: parsed.data }
}

/** Like `callApi`, for a route that always answers with a body. */
export async function callApiFor<Value>(request: ApiRequest, schema: z.ZodType<Value>): Promise<ApiResult<Value>> {
  const result = await callApi(request, schema)

  if (result.kind === 'refused') {
    return result
  }

  if (result.value === null) {
    throw new ApiRequestError(`${request.method} ${request.url} returned no body.`)
  }

  return { kind: 'ok', status: result.status, value: result.value }
}

/** The message of whatever was thrown, for showing on screen. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
