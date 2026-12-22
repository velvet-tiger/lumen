import { z } from 'zod'

import { callApi, callApiFor } from './request.ts'
import type { ApiResult } from './request.ts'

/**
 * The tag routes the UI uses (`packages/server/src/routes/tags.ts`): a workspace's
 * list of tags. The same routes an agent uses. A record's tags change
 * through the record routes, with `tagIds`.
 */

const tagSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  name: z.string().min(1),
  archived: z.boolean(),
  // How many records carry it, archived records included. Only an unused tag can be deleted.
  records: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})

export type Tag = Readonly<z.infer<typeof tagSchema>>

const tagListSchema = z.object({ tags: z.array(tagSchema).readonly() })
const oneTagSchema = z.object({ tag: tagSchema })

function tagsPath(workspaceSlug: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceSlug)}/tags`
}

function tagPath(workspaceSlug: string, tagId: string): string {
  return `${tagsPath(workspaceSlug)}/${encodeURIComponent(tagId)}`
}

/** The workspace's tags by name, current ones first. Archived ones only with `includeArchived`. */
export async function fetchTags(workspaceSlug: string, includeArchived: boolean, signal: AbortSignal): Promise<ApiResult<readonly Tag[]>> {
  const result = await callApiFor({ method: 'GET', url: `${tagsPath(workspaceSlug)}${includeArchived ? '?archived=true' : ''}`, signal }, tagListSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.tags } : result
}

async function oneTag(result: Promise<ApiResult<z.infer<typeof oneTagSchema>>>): Promise<ApiResult<Tag>> {
  const answered = await result

  return answered.kind === 'ok' ? { ...answered, value: answered.value.tag } : answered
}

export function createTag(workspaceSlug: string, name: string): Promise<ApiResult<Tag>> {
  return oneTag(callApiFor({ method: 'POST', url: tagsPath(workspaceSlug), body: { name } }, oneTagSchema))
}

export function renameTag(workspaceSlug: string, tagId: string, name: string): Promise<ApiResult<Tag>> {
  return oneTag(callApiFor({ method: 'PATCH', url: tagPath(workspaceSlug, tagId), body: { name } }, oneTagSchema))
}

export function moveTag(workspaceSlug: string, tagId: string, to: 'archive' | 'restore'): Promise<ApiResult<Tag>> {
  return oneTag(callApiFor({ method: 'POST', url: `${tagPath(workspaceSlug, tagId)}/${to}` }, oneTagSchema))
}

/** Deletes a tag no record carries. A tag in use answers `tag_in_use`. */
export function deleteTag(workspaceSlug: string, tagId: string): Promise<ApiResult<null>> {
  return callApi({ method: 'DELETE', url: tagPath(workspaceSlug, tagId) }, null)
}
