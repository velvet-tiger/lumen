import type { Context } from 'hono'
import { Hono } from 'hono'
import { z } from 'zod'

import type { ActivityEntryView, ActivityRefusal, ActivityService } from '../services/activity.ts'
import { ACTIVITY_CURSOR_MAX_CHARACTERS } from '../services/activity.ts'
import { requireSession, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { invalidRequest, noStore, requireSameOriginForCookies, slugSchema } from './requestRules.ts'
import { WORKSPACES_PATH } from './workspaces.ts'

/**
 * GET /v1/workspaces/:slug/activity: a workspace's changes in a time window,
 * newest first (VEL-551). A thin adapter over `services/activity.ts`.
 *
 * Query: `type` (a record type's name), `surface` (ui, api, mcp, cli), `actor`
 * (an account id, not with `agents`), `agents=true` (API keys and MCP clients
 * only), `from` and `to` (ISO 8601 instants, UTC; the window is `from`
 * inclusive and `to` exclusive, `to` defaults to now, `from` to seven days
 * before `to`), `cursor` (from a previous page's `nextCursor`), `limit` (1 to
 * 100, 50 if left out). A caller who cannot reach the workspace gets 404.
 */

export const ACTIVITY_PATH = `${WORKSPACES_PATH}/:slug/activity`

type Env = { Variables: SessionVariables }

const querySchema = z
  .object({
    type: z.string().max(50).optional(),
    surface: z.string().max(20).optional(),
    actor: z.string().max(200).optional(),
    agents: z.enum(['true', 'false']).optional(),
    from: z.string().max(40).optional(),
    to: z.string().max(40).optional(),
    cursor: z.string().min(1).max(ACTIVITY_CURSOR_MAX_CHARACTERS).optional(),
    limit: z
      .string()
      .regex(/^[0-9]{1,3}$/u)
      .transform(Number)
      .optional(),
  })
  .strict()

const STATUS_BY_REFUSAL = {
  not_found: 404,
  invalid_filter: 400,
  unknown_type: 400,
  invalid_window: 400,
  invalid_cursor: 400,
} as const satisfies Record<ActivityRefusal, number>

function caller(c: Context<Env>) {
  return { actor: c.get('actor'), surface: surfaceOf(c.get('credential')) }
}

/** One change as JSON. The actor's credential names the API key or MCP client that acted for the account. */
function entryJson(view: ActivityEntryView) {
  return {
    recordId: view.recordId,
    recordType: view.recordType,
    action: view.action,
    revision: view.revision,
    title: view.title,
    status: view.status,
    archived: view.archived,
    createdAt: view.createdAt.toISOString(),
    actor: {
      kind: view.actor.kind,
      accountId: view.actor.accountId,
      name: view.actor.name,
      credential: view.actor.credential === null ? null : { kind: view.actor.credential.kind, name: view.actor.credential.name, deleted: view.actor.credential.deleted },
    },
    surface: view.surface,
    summary: view.summary,
    sources: view.sources,
    revertedFrom: view.revertedFrom,
    redactedAt: view.redactedAt?.toISOString() ?? null,
  }
}

export function activityRoutes(dependencies: SessionCheckDependencies & { readonly activity: ActivityService }): Hono<Env> {
  const routes = new Hono<Env>()

  // A person's session only. An API key reaches the record, tag and handbook routes and the rail, not this feed (`apiKeyAccess.test.ts`).
  routes.use(ACTIVITY_PATH, noStore, requireSession(dependencies), requireSameOriginForCookies(dependencies.publicOrigin))

  routes.get(ACTIVITY_PATH, async (c) => {
    const slug = slugSchema.safeParse(c.req.param('slug'))

    if (!slug.success) {
      return c.json({ error: 'not_found' }, 404)
    }

    const params = new URL(c.req.url).searchParams
    const query = querySchema.safeParse(Object.fromEntries(params))

    // A parameter given twice would lose all but one value to Object.fromEntries.
    if (!query.success || [...params.keys()].length !== new Set(params.keys()).size) {
      return invalidRequest(c)
    }

    const outcome = await dependencies.activity.list(caller(c), {
      workspaceSlug: slug.data,
      recordType: query.data.type ?? null,
      surface: query.data.surface ?? null,
      actorAccountId: query.data.actor ?? null,
      agents: query.data.agents === 'true',
      from: query.data.from ?? null,
      to: query.data.to ?? null,
      cursor: query.data.cursor ?? null,
      limit: query.data.limit ?? null,
    })

    if (outcome.kind === 'refused') {
      return c.json({ error: outcome.refusal }, STATUS_BY_REFUSAL[outcome.refusal])
    }

    return c.json(
      {
        changes: outcome.value.changes.map(entryJson),
        nextCursor: outcome.value.nextCursor,
        hiddenCount: outcome.value.hiddenCount,
        window: { from: outcome.value.window.from.toISOString(), to: outcome.value.window.to.toISOString() },
      },
      200,
    )
  })

  return routes
}
