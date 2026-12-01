import type { Context } from 'hono'
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { z } from 'zod'

import type { AuditEntryRow } from '../db/auditReads.ts'
import { AUDIT_PAGE_LIMIT_MAX } from '../services/audit.ts'
import type { AuditRefusal, AuditService } from '../services/audit.ts'
import { accountOf, requireSession } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'

/**
 * GET /v1/audit: a page of the audit log, newest first. A thin adapter over
 * `services/audit.ts`. There is no other audit route: nothing in the app can
 * change or delete an entry.
 *
 * Query: `workspace` (a slug) narrows to one workspace, `cursor` continues
 * from a previous page's `nextCursor`, `limit` is 1 to 100 (50 if left out).
 * A caller who may not read the log, or that workspace's entries, gets 404.
 */

export const AUDIT_PATH = '/v1/audit'

/** Entries on a page when the caller does not say. */
export const AUDIT_PAGE_LIMIT_DEFAULT = 50

type Env = { Variables: SessionVariables }

const querySchema = z
  .object({
    // The same slug rule as routes/workspaces.ts.
    workspace: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u).max(100).optional(),
    cursor: z.string().min(1).max(500).optional(),
    limit: z
      .string()
      .regex(/^[0-9]{1,3}$/u)
      .transform(Number)
      .pipe(z.number().int().min(1).max(AUDIT_PAGE_LIMIT_MAX))
      .optional(),
  })
  .strict()

const STATUS_BY_REFUSAL = {
  not_found: 404,
  invalid_cursor: 400,
} as const satisfies Record<AuditRefusal, number>

const noStore = createMiddleware(async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
})

function entryJson(entry: AuditEntryRow) {
  return {
    id: entry.id,
    occurredAt: entry.occurredAt.toISOString(),
    action: entry.action,
    actor: {
      kind: entry.actorKind,
      accountId: entry.actorAccountId,
      credentialId: entry.actorCredentialId,
      email: entry.actorEmail,
    },
    surface: entry.surface,
    workspace: entry.workspaceId === null ? null : { id: entry.workspaceId, slug: entry.workspaceSlug },
    target: entry.targetType === null || entry.targetId === null ? null : { type: entry.targetType, id: entry.targetId },
    details: entry.details,
    // Until VEL-511 configures Better Auth's trusted proxies, this is whatever
    // IP the client claimed in its headers. The name says so.
    clientReportedIp: entry.ipAddress,
  }
}

function invalidRequest(c: Context): Response {
  return c.json({ error: 'invalid_request' }, 400)
}

export function auditRoutes(dependencies: SessionCheckDependencies & { readonly audit: AuditService }): Hono<Env> {
  const routes = new Hono<Env>()

  routes.get(AUDIT_PATH, noStore, requireSession(dependencies), async (c) => {
    const query = querySchema.safeParse(c.req.query())

    if (!query.success) {
      return invalidRequest(c)
    }

    const outcome = await dependencies.audit.listEntries(accountOf(c).id, {
      workspaceSlug: query.data.workspace ?? null,
      cursor: query.data.cursor ?? null,
      limit: query.data.limit ?? AUDIT_PAGE_LIMIT_DEFAULT,
    })

    if (outcome.kind === 'refused') {
      return c.json({ error: outcome.refusal }, STATUS_BY_REFUSAL[outcome.refusal])
    }

    return c.json({ entries: outcome.value.entries.map(entryJson), nextCursor: outcome.value.nextCursor }, 200)
  })

  return routes
}
