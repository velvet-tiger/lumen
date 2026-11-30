import { z } from 'zod'

import { callApiFor } from './request.ts'
import type { ApiResult } from './request.ts'

/**
 * The workspace API key routes the Settings screen uses (`src/server/routes/apiKeys.ts`,
 * LIT-36). Only an owner reaches them, with the session cookie.
 */

/** The roles a key may hold. Owners never hold one. */
export const API_KEY_ROLES = ['editor', 'viewer'] as const

export type ApiKeyRole = (typeof API_KEY_ROLES)[number]

const apiKeySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  role: z.enum(API_KEY_ROLES),
  status: z.enum(['active', 'revoked']),
  // The prefix and the last four characters. The whole key is never sent again after creation.
  display: z.string().min(1),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
  firstUsedAt: z.iso.datetime().nullable(),
})

export type ApiKey = Readonly<z.infer<typeof apiKeySchema>>

/** A new key: the key as listed, and the whole secret, which this response alone carries. */
export interface CreatedApiKey {
  readonly key: ApiKey
  readonly secret: string
}

const keyListSchema = z.object({ keys: z.array(apiKeySchema).readonly() })
const createdKeySchema = z.object({ key: apiKeySchema, secret: z.string().min(1) })
const oneKeySchema = z.object({ key: apiKeySchema })

function keysPath(workspaceSlug: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceSlug)}/api-keys`
}

/** The workspace's keys, newest first, revoked ones included. */
export async function fetchApiKeys(workspaceSlug: string, signal: AbortSignal): Promise<ApiResult<readonly ApiKey[]>> {
  const result = await callApiFor({ method: 'GET', url: keysPath(workspaceSlug), signal }, keyListSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.keys } : result
}

export async function createApiKey(workspaceSlug: string, input: { readonly name: string; readonly role: ApiKeyRole }): Promise<ApiResult<CreatedApiKey>> {
  return callApiFor({ method: 'POST', url: keysPath(workspaceSlug), body: input }, createdKeySchema)
}

/** Disables a key. Its row and its last use stay, and it is refused on its next request. */
export async function revokeApiKey(workspaceSlug: string, keyId: string): Promise<ApiResult<ApiKey>> {
  const result = await callApiFor(
    { method: 'POST', url: `${keysPath(workspaceSlug)}/${encodeURIComponent(keyId)}/revoke` },
    oneKeySchema,
  )

  return result.kind === 'ok' ? { ...result, value: result.value.key } : result
}
