import { z } from 'zod'

import { callApiFor } from './request.ts'
import type { ApiResult } from './request.ts'

/**
 * The Kelpie Cloud connection routes the UI uses (`src/server/routes/kelpieConnections.ts`,
 * VEL-556). Only an owner of the workspace reaches them. An answer never holds
 * the key, only its last four characters.
 */

const kelpieSchema = z.object({
  status: z.enum(['working', 'failing', 'disconnected']),
  baseUrl: z.string().min(1).nullable(),
  keyLastFour: z.string().length(4).nullable(),
  kelpieWorkspace: z.object({ id: z.string().min(1), name: z.string().min(1) }).nullable(),
  lastError: z.string().min(1).nullable(),
  lastCheckedAt: z.iso.datetime().nullable(),
})

export type KelpieConnection = Readonly<z.infer<typeof kelpieSchema>>

const oneKelpieSchema = z.object({ kelpie: kelpieSchema })

export interface KelpieConnectInput {
  readonly baseUrl: string
  readonly apiKey: string
}

function kelpiePath(workspaceSlug: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceSlug)}/kelpie`
}

async function oneConnection(result: Promise<ApiResult<z.infer<typeof oneKelpieSchema>>>): Promise<ApiResult<KelpieConnection>> {
  const answered = await result

  return answered.kind === 'ok' ? { ...answered, value: answered.value.kelpie } : answered
}

export function fetchKelpie(workspaceSlug: string, signal: AbortSignal): Promise<ApiResult<KelpieConnection>> {
  return oneConnection(callApiFor({ method: 'GET', url: kelpiePath(workspaceSlug), signal }, oneKelpieSchema))
}

/** Saves the address and key, then checks the key. A key Kelpie refuses is still saved, with the reason. */
export function connectKelpie(workspaceSlug: string, input: KelpieConnectInput): Promise<ApiResult<KelpieConnection>> {
  return oneConnection(callApiFor({ method: 'PUT', url: kelpiePath(workspaceSlug), body: input }, oneKelpieSchema))
}

/** Checks the saved key again. */
export function testKelpie(workspaceSlug: string): Promise<ApiResult<KelpieConnection>> {
  return oneConnection(callApiFor({ method: 'POST', url: `${kelpiePath(workspaceSlug)}/test` }, oneKelpieSchema))
}

/** Removes the saved key. The address stays. */
export function disconnectKelpie(workspaceSlug: string): Promise<ApiResult<KelpieConnection>> {
  return oneConnection(callApiFor({ method: 'DELETE', url: kelpiePath(workspaceSlug) }, oneKelpieSchema))
}
