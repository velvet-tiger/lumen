import { z } from 'zod'

import { callApiFor } from './request.ts'
import type { ApiResult } from './request.ts'
import { roleSchema } from './workspaceApi.ts'
import type { Role } from './workspaceApi.ts'

/**
 * The platform admin routes under /v1/admin (ADR-0005). The server answers
 * 404 to anyone who is not a platform admin.
 */

export const ADMIN_API_URL = '/v1/admin'

const workspaceSummarySchema = z.object({ id: z.string().min(1), slug: z.string().min(1), name: z.string().min(1) })

const adminWorkspaceSchema = workspaceSummarySchema.extend({
  memberCount: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
})

const detailSchema = z.object({
  workspace: workspaceSummarySchema,
  members: z
    .array(z.object({ accountId: z.string().min(1), name: z.string(), email: z.string().min(1), role: roleSchema, joinedAt: z.iso.datetime() }))
    .readonly(),
  invitations: z.array(z.object({ id: z.string().min(1), email: z.string().min(1), role: roleSchema, expiresAt: z.iso.datetime() })).readonly(),
})

const accountSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  email: z.string().min(1),
  createdAt: z.iso.datetime(),
  platformAdmin: z.boolean(),
  access: z.enum(['signed_in', 'revoked', 'not_invited']),
})

const signInInvitationSchema = z.object({
  id: z.string().min(1),
  email: z.string().min(1),
  invitedAt: z.iso.datetime(),
  state: z.enum(['invited', 'revoked']),
})

const accountsSchema = z.object({ accounts: z.array(accountSchema).readonly(), invitations: z.array(signInInvitationSchema).readonly() })

export type AdminWorkspace = Readonly<z.infer<typeof adminWorkspaceSchema>>
export type AdminWorkspaceDetail = Readonly<z.infer<typeof detailSchema>>
export type AdminAccount = Readonly<z.infer<typeof accountSchema>>
export type AdminSignInInvitation = Readonly<z.infer<typeof signInInvitationSchema>>
export type AdminAccounts = Readonly<z.infer<typeof accountsSchema>>

function workspacePath(slug: string): string {
  return `${ADMIN_API_URL}/workspaces/${encodeURIComponent(slug)}`
}

export async function fetchAdminWorkspaces(signal: AbortSignal): Promise<ApiResult<readonly AdminWorkspace[]>> {
  const result = await callApiFor({ method: 'GET', url: `${ADMIN_API_URL}/workspaces`, signal }, z.object({ workspaces: z.array(adminWorkspaceSchema).readonly() }))

  return result.kind === 'ok' ? { ...result, value: result.value.workspaces } : result
}

export function fetchAdminWorkspace(slug: string, signal: AbortSignal): Promise<ApiResult<AdminWorkspaceDetail>> {
  return callApiFor({ method: 'GET', url: workspacePath(slug), signal }, detailSchema)
}

export function fetchAdminAccounts(signal: AbortSignal): Promise<ApiResult<AdminAccounts>> {
  return callApiFor({ method: 'GET', url: `${ADMIN_API_URL}/accounts`, signal }, accountsSchema)
}

const oneWorkspaceSchema = z.object({ workspace: workspaceSummarySchema })

export async function createWorkspace(input: {
  readonly slug: string
  readonly name: string
  readonly ownerAccountId: string | null
}): Promise<ApiResult<z.infer<typeof workspaceSummarySchema>>> {
  const body = input.ownerAccountId === null ? { slug: input.slug, name: input.name } : input
  const result = await callApiFor({ method: 'POST', url: `${ADMIN_API_URL}/workspaces`, body }, oneWorkspaceSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.workspace } : result
}

export async function renameWorkspace(slug: string, name: string): Promise<ApiResult<z.infer<typeof workspaceSummarySchema>>> {
  const result = await callApiFor({ method: 'PATCH', url: workspacePath(slug), body: { name } }, oneWorkspaceSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.workspace } : result
}

export function setMemberRole(slug: string, accountId: string, role: Role): Promise<ApiResult<{ readonly result: string; readonly role: Role }>> {
  return callApiFor(
    { method: 'PUT', url: `${workspacePath(slug)}/members/${encodeURIComponent(accountId)}`, body: { role } },
    z.object({ result: z.enum(['added', 'changed', 'unchanged']), role: roleSchema }),
  )
}

export function inviteToSignIn(email: string): Promise<ApiResult<{ readonly email: string }>> {
  return callApiFor({ method: 'POST', url: `${ADMIN_API_URL}/accounts/invite`, body: { email } }, z.object({ email: z.string() }))
}

export function revokeAccess(email: string): Promise<ApiResult<{ readonly changed: boolean }>> {
  return callApiFor(
    { method: 'POST', url: `${ADMIN_API_URL}/accounts/revoke`, body: { email } },
    z.object({ changed: z.boolean(), email: z.string(), sessionsEnded: z.number() }),
  )
}

export function reinstateAccess(email: string): Promise<ApiResult<{ readonly changed: boolean }>> {
  return callApiFor({ method: 'POST', url: `${ADMIN_API_URL}/accounts/reinstate`, body: { email } }, z.object({ changed: z.boolean(), email: z.string() }))
}

/** The reasons a revision's content can be removed, as the server accepts them (ADR-0021). */
export const REDACTION_REASONS = ['secret', 'patient_information', 'other'] as const
export type RedactionReason = (typeof REDACTION_REASONS)[number]

const removedRevisionSchema = z.object({ revision: z.number().int().positive(), redactedAt: z.iso.datetime() })

/** Removes one revision's content (VEL-578, ADR-0021). The answer names the revision and the time, never the content. */
export function removeRevisionContent(
  slug: string,
  recordId: string,
  revision: number,
  reason: RedactionReason,
): Promise<ApiResult<z.infer<typeof removedRevisionSchema>>> {
  return callApiFor(
    { method: 'POST', url: `${workspacePath(slug)}/records/${encodeURIComponent(recordId)}/revisions/${revision}/redact`, body: { reason } },
    removedRevisionSchema,
  )
}
