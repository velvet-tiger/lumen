import { z } from 'zod'

import { callApi, callApiFor } from './request.ts'
import type { ApiResult } from './request.ts'

/**
 * The OAuth routes the UI uses (`packages/server/src/routes/oauth.ts`, VEL-550,
 * ADR-0019): the consent page for an MCP client, and the person's connected
 * apps.
 */

export const OAUTH_ACCESS_LEVELS = ['read', 'write'] as const

export type OAuthAccessLevel = (typeof OAUTH_ACCESS_LEVELS)[number]

const clientSchema = z.object({
  clientId: z.string().min(1),
  name: z.string().nullable(),
  // The host a person can check. A name is only what the client says it is.
  host: z.string().nullable(),
  logoUri: z.string().nullable(),
})

export type OAuthClient = Readonly<z.infer<typeof clientSchema>>

const redirectSchema = z.object({ redirectUrl: z.url() })

const connectionSchema = z.object({
  id: z.string().min(1),
  client: clientSchema,
  access: z.enum(OAUTH_ACCESS_LEVELS),
  workspaces: z.array(z.object({ id: z.string().min(1), slug: z.string().min(1), name: z.string().min(1) })).readonly(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
  // `ended`: nothing of this connection can be used any more. Revoking it removes it from the list.
  status: z.enum(['live', 'ended']),
})

export type OAuthConnection = Readonly<z.infer<typeof connectionSchema>>

const consentSchema = z.object({
  client: clientSchema,
  requestedAccess: z.enum(OAUTH_ACCESS_LEVELS),
  workspaces: z
    .array(z.object({ id: z.string().min(1), slug: z.string().min(1), name: z.string().min(1), role: z.enum(['owner', 'editor', 'viewer']) }))
    .readonly(),
  // The person's live connections to this same app. Approving adds another; it changes none of these.
  existingConnections: z.array(connectionSchema).readonly(),
})

export type ConsentRequest = Readonly<z.infer<typeof consentSchema>>

const connectionListSchema = z.object({ connections: z.array(connectionSchema).readonly() })

const CONSENT_PATH = '/v1/oauth/consent'
const CONNECTIONS_PATH = '/v1/oauth/connections'

/** What the consent page shows for the signed request in its own query string. */
export function fetchConsentRequest(oauthQuery: string, signal: AbortSignal): Promise<ApiResult<ConsentRequest>> {
  return callApiFor({ method: 'GET', url: `${CONSENT_PATH}?query=${encodeURIComponent(oauthQuery)}`, signal }, consentSchema)
}

/** Approves the client for the chosen workspaces and access. Answers where to send the browser. */
export async function approveConsent(input: {
  readonly oauthQuery: string
  readonly workspaceIds: readonly string[]
  readonly access: OAuthAccessLevel
}): Promise<ApiResult<string>> {
  const result = await callApiFor({ method: 'POST', url: `${CONSENT_PATH}/approve`, body: input }, redirectSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.redirectUrl } : result
}

/** Tells the client no. Answers where to send the browser. */
export async function denyConsent(oauthQuery: string): Promise<ApiResult<string>> {
  const result = await callApiFor({ method: 'POST', url: `${CONSENT_PATH}/deny`, body: { oauthQuery } }, redirectSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.redirectUrl } : result
}

/** The person's connected apps, newest first. */
export async function fetchConnections(signal: AbortSignal): Promise<ApiResult<readonly OAuthConnection[]>> {
  const result = await callApiFor({ method: 'GET', url: CONNECTIONS_PATH, signal }, connectionListSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.connections } : result
}

/** Revokes one connected app. Its tokens stop at their next request. */
export async function revokeConnection(connectionId: string): Promise<ApiResult<null>> {
  return callApi({ method: 'DELETE', url: `${CONNECTIONS_PATH}/${encodeURIComponent(connectionId)}` }, null)
}
