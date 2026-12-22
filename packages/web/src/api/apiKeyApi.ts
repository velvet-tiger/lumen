import { z } from 'zod'

import { callApiFor } from './request.ts'
import type { ApiResult } from './request.ts'

/**
 * The API key routes the UI uses (`packages/server/src/routes/apiKeys.ts`, VEL-542,
 * ADR-0015). A person makes and revokes their own keys. An owner of a workspace
 * sees and revokes the keys of its members.
 */

/** The roles a key may hold: a ceiling on the person's own rights. Owners do not hold one. */
export const API_KEY_ROLES = ['editor', 'viewer'] as const

export type ApiKeyRole = (typeof API_KEY_ROLES)[number]

const apiKeySchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  // The person's name, or null when the account has none.
  personName: z.string().nullable(),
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

const MY_KEYS_PATH = '/v1/api-keys'

function workspaceKeysPath(workspaceSlug: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceSlug)}/api-keys`
}

/** The caller's own keys, newest first, revoked ones included. */
export async function fetchMyApiKeys(signal: AbortSignal): Promise<ApiResult<readonly ApiKey[]>> {
  const result = await callApiFor({ method: 'GET', url: MY_KEYS_PATH, signal }, keyListSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.keys } : result
}

/** Makes a key for the caller. The secret comes back once, in this answer. */
export async function createMyApiKey(input: { readonly name: string; readonly role: ApiKeyRole }): Promise<ApiResult<CreatedApiKey>> {
  return callApiFor({ method: 'POST', url: MY_KEYS_PATH, body: input }, createdKeySchema)
}

/** Disables one of the caller's keys. Its row and its last use stay. */
export async function revokeMyApiKey(keyId: string): Promise<ApiResult<ApiKey>> {
  const result = await callApiFor({ method: 'POST', url: `${MY_KEYS_PATH}/${encodeURIComponent(keyId)}/revoke` }, oneKeySchema)

  return result.kind === 'ok' ? { ...result, value: result.value.key } : result
}

/** The keys of a workspace's members, for its owner. */
export async function fetchWorkspaceApiKeys(workspaceSlug: string, signal: AbortSignal): Promise<ApiResult<readonly ApiKey[]>> {
  const result = await callApiFor({ method: 'GET', url: workspaceKeysPath(workspaceSlug), signal }, keyListSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.keys } : result
}

/** Disables a member's key, for the workspace's owner. */
export async function revokeWorkspaceApiKey(workspaceSlug: string, keyId: string): Promise<ApiResult<ApiKey>> {
  const result = await callApiFor(
    { method: 'POST', url: `${workspaceKeysPath(workspaceSlug)}/${encodeURIComponent(keyId)}/revoke` },
    oneKeySchema,
  )

  return result.kind === 'ok' ? { ...result, value: result.value.key } : result
}
