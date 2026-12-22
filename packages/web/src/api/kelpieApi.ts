import { z } from 'zod'

import { callApiFor } from './request.ts'
import type { ApiResult } from './request.ts'

/**
 * The Kelpie Cloud connection routes the UI uses (`packages/server/src/routes/kelpieConnections.ts`,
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
  // Whether Kelpie tells Lumen when items change (VEL-562). The webhook's secret is never sent.
  webhookStatus: z.enum(['registered', 'failing', 'none']),
  webhookFailure: z.string().min(1).nullable(),
})

export type KelpieConnection = Readonly<z.infer<typeof kelpieSchema>>

const oneKelpieSchema = z.object({ kelpie: kelpieSchema })

const memberSchema = z.object({ name: z.string(), email: z.string().nullable(), role: z.string().nullable() })

// The people with no match between Lumen and the connected Kelpie workspace (VEL-561). Persons by id and name only.
const memberMatchesSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('not_connected') }),
  z.object({ kind: z.literal('unavailable'), reason: z.string(), message: z.string() }),
  z.object({
    kind: z.literal('read'),
    kelpieWorkspaceName: z.string().nullable(),
    people: z.array(z.object({ id: z.string().min(1), name: z.string() })).readonly(),
    members: z.array(memberSchema).readonly(),
    ambiguous: z.array(z.object({ email: z.string(), members: z.array(memberSchema).readonly() })).readonly(),
  }),
])

export type KelpieMemberMatches = Readonly<z.infer<typeof memberMatchesSchema>>

const memberMatchesAnswerSchema = z.object({ matches: memberMatchesSchema })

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

/** Current Persons with no Kelpie user, and Kelpie users with no Person. Owners only. Read live from Kelpie. */
export async function fetchKelpieMemberMatches(workspaceSlug: string, signal: AbortSignal): Promise<ApiResult<KelpieMemberMatches>> {
  const answered = await callApiFor({ method: 'GET', url: `${kelpiePath(workspaceSlug)}/member-matches`, signal }, memberMatchesAnswerSchema)

  return answered.kind === 'ok' ? { ...answered, value: answered.value.matches } : answered
}

/** Removes the saved key. The address stays. */
export function disconnectKelpie(workspaceSlug: string): Promise<ApiResult<KelpieConnection>> {
  return oneConnection(callApiFor({ method: 'DELETE', url: kelpiePath(workspaceSlug) }, oneKelpieSchema))
}
