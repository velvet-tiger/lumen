import { ApiRequestError, readApi } from '../api/request.ts'
import type { ApiRequest, ApiResult } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import type { ReadState } from '../api/useApiRead.ts'

/**
 * The API, for an instance's own screens and panels (ADR-0034): the same
 * routes an agent uses, with the person's session.
 */

const API_ROOT = '/v1/'

export type LumenRequest = {
  readonly method: ApiRequest['method']
  /** A path on this server that starts with `/v1/`, with any query string. See `extensionPath`. */
  readonly path: string
  readonly body?: object
  readonly signal?: AbortSignal
}

/** The path the browser would send, or null for an address on another origin. */
function sentPath(path: string): string | null {
  const { origin } = window.location

  // Without this, `//other.example/v1/` and `v1/` would be read against the page's address.
  if (!path.startsWith('/') || !URL.canParse(path, origin)) {
    return null
  }

  const url = new URL(path, origin)

  return url.origin === origin ? url.pathname : null
}

/**
 * Sends one request. `read` checks the answer and returns the value, or
 * throws. A Zod schema's `parse` is one. A refusal comes back as a value, with
 * its code. A server error, no connection, or an answer `read` throws on
 * rejects.
 */
export async function callLumen<Value>({ method, path, body, signal }: LumenRequest, read: (answer: unknown) => Value): Promise<ApiResult<Value>> {
  // Checked as the browser would send it, so `/v1/../` cannot leave the API.
  if (!path.startsWith(API_ROOT) || !(sentPath(path)?.startsWith(API_ROOT) ?? false)) {
    throw new ApiRequestError(`callLumen calls paths that start with ${API_ROOT} on this server, not "${path}".`)
  }

  return readApi({ method, url: path, ...(body === undefined ? {} : { body }), ...(signal === undefined ? {} : { signal }) }, read)
}

/**
 * The path of an extension's route in one workspace. `path` is the route's
 * own, such as `/rotas` or `/rotas/${encodeURIComponent(id)}`. Throws when it
 * leads out of the extension, as an id of `..` would.
 */
export function extensionPath(namespace: string, workspaceSlug: string, path: string): string {
  const base = `/v1/ext/${encodeURIComponent(namespace)}/workspaces/${encodeURIComponent(workspaceSlug)}`

  if (!path.startsWith('/') || !(sentPath(`${base}${path}`)?.startsWith(`${base}/`) ?? false)) {
    throw new ApiRequestError(`"${path}" is not a path of the extension "${namespace}". Start it with / and encode each value in it.`)
  }

  return `${base}${path}`
}

/**
 * Reads a path when the component opens, and again when the path changes or on
 * `reload`. A new path goes back to loading at once. `reload` keeps the value
 * on screen until the new one arrives.
 */
export function useLumenRead<Value>(path: string, read: (answer: unknown) => Value): { readonly state: ReadState<Value>; readonly reload: () => void } {
  return useApiRead((signal) => callLumen({ method: 'GET', path, signal }, read), path)
}
