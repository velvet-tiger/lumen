import { ApiRequestError, readApi } from '../api/request.ts'
import type { ApiRequest, ApiResult } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import type { ReadState } from '../api/useApiRead.ts'
import { isPathAsWritten } from './addresses.ts'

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

/**
 * Sends one request. `read` checks the answer and returns the value, or
 * throws. A Zod schema's `parse` is one. A refusal comes back as a value, with
 * its code. A server error, no connection, or an answer `read` throws on
 * rejects.
 */
export async function callLumen<Value>({ method, path, body, signal }: LumenRequest, read: (answer: unknown) => Value): Promise<ApiResult<Value>> {
  if (!path.startsWith(API_ROOT) || !isPathAsWritten(path)) {
    throw new ApiRequestError(`callLumen calls paths that start with ${API_ROOT} on this server, with each value encoded and not "." or "..". It cannot call "${path}".`)
  }

  return readApi({ method, url: path, ...(body === undefined ? {} : { body }), ...(signal === undefined ? {} : { signal }) }, read)
}

/**
 * The path of an extension's route in one workspace. `path` is the route's
 * own, such as `/rotas` or `/rotas/${encodeURIComponent(id)}`. Throws when the
 * browser would send another path, as it would for an id of `..`.
 */
export function extensionPath(namespace: string, workspaceSlug: string, path: string): string {
  const base = `/v1/ext/${encodeURIComponent(namespace)}/workspaces/${encodeURIComponent(workspaceSlug)}`

  if (!path.startsWith('/') || !isPathAsWritten(`${base}${path}`)) {
    throw new ApiRequestError(`"${path}" is not a path of the extension "${namespace}". Start it with / and encode each value in it. A value cannot be "." or "..".`)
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
