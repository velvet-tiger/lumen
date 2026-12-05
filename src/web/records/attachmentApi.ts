import { z } from 'zod'

import { callApi, callApiFor, messageOf } from '../api/request.ts'
import type { ApiResult } from '../api/request.ts'
import { attachmentRefusalMessage } from './recordMessages.ts'

/**
 * The attachment routes (VEL-530, ADR-0023): a record's files, listed,
 * uploaded, downloaded and removed through Lumen, never from the bucket.
 */

const attachmentSchema = z.object({
  id: z.string(),
  recordId: z.string(),
  fileName: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  sha256: z.string(),
  createdAt: z.string(),
  uploader: z.object({ kind: z.string(), accountId: z.string().nullable(), name: z.string().nullable() }),
})

export type Attachment = Readonly<z.infer<typeof attachmentSchema>>

const attachmentListSchema = z.object({
  attachments: z.array(attachmentSchema),
  truncated: z.boolean(),
  /** The largest file the server takes, in bytes. */
  maxBytes: z.number().int().positive(),
})

export type AttachmentList = Readonly<z.infer<typeof attachmentListSchema>>

const uploadedSchema = z.object({ attachment: attachmentSchema })

/** A record's attachments: `GET`, and `POST` to upload. */
export function attachmentsPath(workspaceSlug: string, recordId: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceSlug)}/records/${encodeURIComponent(recordId)}/attachments`
}

/** One attachment: `GET` downloads it, `DELETE` removes it. The record body's images point here. */
export function attachmentPath(workspaceSlug: string, recordId: string, attachmentId: string): string {
  return `${attachmentsPath(workspaceSlug, recordId)}/${encodeURIComponent(attachmentId)}`
}

export async function fetchAttachments(workspaceSlug: string, recordId: string, signal: AbortSignal): Promise<ApiResult<AttachmentList>> {
  return callApiFor({ method: 'GET', url: attachmentsPath(workspaceSlug, recordId), signal }, attachmentListSchema)
}

/** Uploads one file to a saved record. */
export async function uploadAttachment(workspaceSlug: string, recordId: string, file: File): Promise<ApiResult<Attachment>> {
  const form = new FormData()
  form.append('file', file, file.name)

  const result = await callApiFor({ method: 'POST', url: attachmentsPath(workspaceSlug, recordId), form }, uploadedSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.attachment } : result
}

export async function removeAttachment(workspaceSlug: string, recordId: string, attachmentId: string): Promise<ApiResult<null>> {
  return callApi({ method: 'DELETE', url: attachmentPath(workspaceSlug, recordId, attachmentId) }, null)
}

/** An attachment change either worked, or failed with a message to show. */
export type AttachmentChange<Value> = { readonly kind: 'ok'; readonly value: Value } | { readonly kind: 'failed'; readonly message: string }

/**
 * Sends one attachment change. A refusal becomes the attachment wording, with
 * `limit` naming the size limit for `too_large`, and an unexpected failure its
 * error.
 */
export async function sendAttachmentChange<Value>(call: () => Promise<ApiResult<Value>>, limit: string | null): Promise<AttachmentChange<Value>> {
  try {
    const result = await call()

    return result.kind === 'ok' ? { kind: 'ok', value: result.value } : { kind: 'failed', message: attachmentRefusalMessage(result.error, limit) }
  } catch (error: unknown) {
    return { kind: 'failed', message: messageOf(error) }
  }
}
