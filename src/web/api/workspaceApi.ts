import { z } from 'zod'

import { callApi, callApiFor } from './request.ts'
import type { ApiResult } from './request.ts'

/**
 * The workspace routes the UI uses: members and invitations for a workspace's
 * owner, and a person's own invitations. The same routes an agent uses.
 */

export const roleSchema = z.enum(['owner', 'editor', 'viewer'])
export type Role = z.infer<typeof roleSchema>
export const ROLES: readonly Role[] = roleSchema.options

const memberSchema = z.object({
  accountId: z.string().min(1),
  name: z.string(),
  email: z.string().min(1),
  role: roleSchema,
  joinedAt: z.iso.datetime(),
})

const invitationSchema = z.object({
  id: z.string().min(1),
  email: z.string().min(1),
  role: roleSchema,
  expiresAt: z.iso.datetime(),
})

const receivedInvitationSchema = z.object({
  id: z.string().min(1),
  role: roleSchema,
  expiresAt: z.iso.datetime(),
  workspace: z.object({ id: z.string().min(1), slug: z.string().min(1), name: z.string().min(1) }),
})

export type Member = Readonly<z.infer<typeof memberSchema>>
export type Invitation = Readonly<z.infer<typeof invitationSchema>>
export type ReceivedInvitation = Readonly<z.infer<typeof receivedInvitationSchema>>

const membersSchema = z.object({ members: z.array(memberSchema).readonly() })
const invitationsSchema = z.object({ invitations: z.array(invitationSchema).readonly() })
const oneInvitationSchema = z.object({ invitation: invitationSchema })
const receivedSchema = z.object({ invitations: z.array(receivedInvitationSchema).readonly() })
const acceptedSchema = z.object({ workspace: z.object({ slug: z.string().min(1) }) })

function workspacePath(slug: string): string {
  return `/v1/workspaces/${encodeURIComponent(slug)}`
}

export async function fetchMembers(slug: string, signal: AbortSignal): Promise<ApiResult<readonly Member[]>> {
  const result = await callApiFor({ method: 'GET', url: `${workspacePath(slug)}/members`, signal }, membersSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.members } : result
}

export async function fetchInvitations(slug: string, signal: AbortSignal): Promise<ApiResult<readonly Invitation[]>> {
  const result = await callApiFor({ method: 'GET', url: `${workspacePath(slug)}/invitations`, signal }, invitationsSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.invitations } : result
}

export function changeRole(slug: string, accountId: string, role: Role): Promise<ApiResult<null>> {
  return callApi({ method: 'PUT', url: `${workspacePath(slug)}/members/${encodeURIComponent(accountId)}`, body: { role } }, null)
}

export function removeMember(slug: string, accountId: string): Promise<ApiResult<null>> {
  return callApi({ method: 'DELETE', url: `${workspacePath(slug)}/members/${encodeURIComponent(accountId)}` }, null)
}

export async function invite(slug: string, input: { readonly email: string; readonly role: Role }): Promise<ApiResult<Invitation>> {
  const result = await callApiFor({ method: 'POST', url: `${workspacePath(slug)}/invitations`, body: input }, oneInvitationSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.invitation } : result
}

export function cancelInvitation(slug: string, invitationId: string): Promise<ApiResult<null>> {
  return callApi({ method: 'DELETE', url: `${workspacePath(slug)}/invitations/${encodeURIComponent(invitationId)}` }, null)
}

export async function resendInvitation(slug: string, invitationId: string): Promise<ApiResult<Invitation>> {
  const result = await callApiFor(
    { method: 'POST', url: `${workspacePath(slug)}/invitations/${encodeURIComponent(invitationId)}/resend` },
    oneInvitationSchema,
  )

  return result.kind === 'ok' ? { ...result, value: result.value.invitation } : result
}

export const RECEIVED_INVITATIONS_URL = '/v1/invitations'

export async function fetchReceivedInvitations(signal: AbortSignal): Promise<ApiResult<readonly ReceivedInvitation[]>> {
  const result = await callApiFor({ method: 'GET', url: RECEIVED_INVITATIONS_URL, signal }, receivedSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.invitations } : result
}

/** Resolves with the slug of the workspace joined. */
export async function acceptInvitation(invitationId: string): Promise<ApiResult<string>> {
  const result = await callApiFor({ method: 'POST', url: `${RECEIVED_INVITATIONS_URL}/${encodeURIComponent(invitationId)}/accept` }, acceptedSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.workspace.slug } : result
}

export function declineInvitation(invitationId: string): Promise<ApiResult<null>> {
  return callApi({ method: 'POST', url: `${RECEIVED_INVITATIONS_URL}/${encodeURIComponent(invitationId)}/decline` }, null)
}
