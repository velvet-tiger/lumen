import { z } from 'zod'

import { callApiFor } from '../api/request.ts'
import type { ApiResult } from '../api/request.ts'

/**
 * The handbook routes the UI uses (`packages/server/src/routes/handbook.ts`): the
 * same ones an agent uses. A page's content changes through the record
 * routes.
 */

const handbookPageSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  slug: z.string(),
  status: z.string().min(1),
  kind: z.string().nullable(),
  // The parent the person sees, or null at the top.
  parentId: z.string().min(1).nullable(),
  // A parent the tree leaves out because it is archived.
  detached: z.boolean(),
  archived: z.boolean(),
  revision: z.number().int().positive(),
  tags: z.array(z.object({ id: z.string().min(1), name: z.string().min(1), archived: z.boolean() })).readonly(),
})

const treeSchema = z.object({ pages: z.array(handbookPageSchema).readonly(), truncated: z.boolean() })
const movedSchema = z.object({ page: handbookPageSchema })

export type HandbookPage = Readonly<z.infer<typeof handbookPageSchema>>
export type HandbookTree = Readonly<z.infer<typeof treeSchema>>

export interface HandbookQuery {
  /** Only pages with this tag, as a flat list by title. */
  readonly tagId: string | null
  readonly includeArchived: boolean
}

function handbookPath(workspaceSlug: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceSlug)}/handbook`
}

/** The workspace's pages: in tree order, or the pages with one tag by title. */
export async function fetchHandbook(workspaceSlug: string, query: HandbookQuery, signal: AbortSignal): Promise<ApiResult<HandbookTree>> {
  const params = new URLSearchParams()

  if (query.tagId !== null) {
    params.set('tag', query.tagId)
  }

  if (query.includeArchived) {
    params.set('archived', 'true')
  }

  const search = params.toString()

  return callApiFor({ method: 'GET', url: `${handbookPath(workspaceSlug)}${search === '' ? '' : `?${search}`}`, signal }, treeSchema)
}

/** Where a move puts a page: under `parentId` (null: the top), just before `beforeId` (null: last). */
export interface PageMove {
  readonly parentId: string | null
  readonly beforeId: string | null
}

/** Moves a page at `revision`. A page that has moved on answers 409 `stale`. */
export async function movePage(workspaceSlug: string, pageId: string, revision: number, move: PageMove): Promise<ApiResult<HandbookPage>> {
  const result = await callApiFor(
    { method: 'POST', url: `${handbookPath(workspaceSlug)}/${encodeURIComponent(pageId)}/move`, headers: { 'if-match': `"${revision}"` }, body: move },
    movedSchema,
  )

  return result.kind === 'ok' ? { ...result, value: result.value.page } : result
}
