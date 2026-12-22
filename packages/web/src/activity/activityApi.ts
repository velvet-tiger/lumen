import { z } from 'zod'

import { callApiFor } from '../api/request.ts'
import type { ApiResult } from '../api/request.ts'

/**
 * The workspace activity feed as `GET /v1/workspaces/:slug/activity` serves it
 * (`packages/server/src/routes/activity.ts`, VEL-551). The feed is built on revisions,
 * so it shows only the changes a person can see.
 */

const credentialSchema = z
  .object({
    kind: z.enum(['api_key', 'oauth_grant']),
    name: z.string().nullable(),
    deleted: z.boolean(),
  })
  .strict()

const actorSchema = z
  .object({
    kind: z.enum(['account', 'api_key', 'oauth_grant', 'operator', 'system']),
    accountId: z.string().min(1).nullable(),
    name: z.string().nullable(),
    credential: credentialSchema.nullable(),
  })
  .strict()

const changeSchema = z
  .object({
    recordId: z.string().min(1),
    recordType: z.string().min(1),
    action: z.enum(['created', 'updated', 'reverted', 'archived', 'restored', 'external_ref_added', 'external_ref_removed']),
    revision: z.number().int().min(1),
    title: z.string(),
    status: z.string(),
    archived: z.boolean(),
    createdAt: z.iso.datetime(),
    actor: actorSchema,
    surface: z.enum(['ui', 'api', 'mcp', 'cli', 'migration']),
    summary: z.string().nullable(),
    sources: z.array(z.string()).readonly(),
    revertedFrom: z.number().int().min(1).nullable(),
    // Set when a platform admin removed the revision's content (ADR-0021).
    redactedAt: z.iso.datetime().nullable(),
  })
  .strict()

const feedSchema = z
  .object({
    changes: z.array(changeSchema).readonly(),
    nextCursor: z.string().min(1).nullable(),
    // Null when a surface, person or agents filter is set: the server gives no count then.
    hiddenCount: z.number().int().min(0).nullable(),
    window: z.object({ from: z.iso.datetime(), to: z.iso.datetime() }).strict(),
  })
  .strict()

export type ActivityChange = Readonly<z.infer<typeof changeSchema>>
export type ActivityFeed = Readonly<z.infer<typeof feedSchema>>

/** One request for a page of the feed. Each absent filter is null. */
export interface ActivityQuery {
  readonly workspaceSlug: string
  readonly recordType: string | null
  readonly surface: string | null
  readonly actorAccountId: string | null
  readonly agentsOnly: boolean
  /** ISO 8601 instant, UTC, inclusive. */
  readonly from: string | null
  /** ISO 8601 instant, UTC, exclusive. */
  readonly to: string | null
  readonly cursor: string | null
}

/** The URL for a page of the feed. Each parameter appears once, as the route requires. */
export function activityUrl(query: ActivityQuery): string {
  const params = new URLSearchParams()

  if (query.recordType !== null) {
    params.set('type', query.recordType)
  }

  if (query.surface !== null) {
    params.set('surface', query.surface)
  }

  if (query.actorAccountId !== null) {
    params.set('actor', query.actorAccountId)
  }

  if (query.agentsOnly) {
    params.set('agents', 'true')
  }

  if (query.from !== null) {
    params.set('from', query.from)
  }

  if (query.to !== null) {
    params.set('to', query.to)
  }

  if (query.cursor !== null) {
    params.set('cursor', query.cursor)
  }

  const path = `/v1/workspaces/${encodeURIComponent(query.workspaceSlug)}/activity`
  const search = params.toString()

  return search.length === 0 ? path : `${path}?${search}`
}

export function fetchActivity(query: ActivityQuery, signal: AbortSignal): Promise<ApiResult<ActivityFeed>> {
  return callApiFor({ method: 'GET', url: activityUrl(query), signal }, feedSchema)
}
