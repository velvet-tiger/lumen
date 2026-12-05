import type { Context } from 'hono'
import { Hono } from 'hono'
import { z } from 'zod'

import type { ContractingEntityRefusal, ContractingEntityService, ContractingEntityView } from '../services/contractingEntities.ts'
import { requireCaller, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { invalidRequest, noStore, requireSameOriginForCookies } from './requestRules.ts'

/**
 * The contracting entity list (VEL-601, ADR-0025): a thin adapter over
 * `services/contractingEntities.ts`.
 *
 *   GET /v1/contracting-entities   every current entry; `includeArchived=true` adds archived ones
 *
 * Any signed-in person and any API key reads it: the list is
 * organisation-wide, so no workspace is named. A platform admin changes it
 * under `/v1/admin/contracting-entities` (`routes/admin.ts`).
 */

export const CONTRACTING_ENTITIES_PATH = '/v1/contracting-entities'

export interface ContractingEntityRouteDependencies extends SessionCheckDependencies {
  readonly contractingEntities: ContractingEntityService
  /** The public origin. Changes made with a session cookie must come from it. */
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

/** The HTTP status for each refusal. Exported so the admin routes and a test of the UI's messages share it. */
export const CONTRACTING_ENTITY_REFUSAL_STATUSES = {
  not_found: 404,
  invalid_request: 400,
  invalid_contracting_entity_key: 400,
  invalid_contracting_entity_name: 400,
  contracting_entity_key_taken: 409,
  contracting_entity_name_taken: 409,
  contracting_entity_already_archived: 409,
  contracting_entity_not_archived: 409,
} as const satisfies Record<ContractingEntityRefusal, number>

const listQuerySchema = z.object({ includeArchived: z.enum(['true', 'false']).optional() }).strict()

export function contractingEntityRefusal(c: Context, reason: ContractingEntityRefusal): Response {
  return c.json({ error: reason }, CONTRACTING_ENTITY_REFUSAL_STATUSES[reason])
}

/** An entry as JSON: times as ISO 8601. */
export function contractingEntityJson(view: ContractingEntityView) {
  return {
    id: view.id,
    key: view.key,
    name: view.name,
    archived: view.archived,
    createdAt: view.createdAt.toISOString(),
    updatedAt: view.updatedAt.toISOString(),
  }
}

export function contractingEntityRoutes(dependencies: ContractingEntityRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const { contractingEntities } = dependencies

  // `/*` also matches the bare path in Hono. requireCaller runs once per request.
  routes.use(`${CONTRACTING_ENTITIES_PATH}/*`, noStore, requireCaller(dependencies), requireSameOriginForCookies(dependencies.publicOrigin))

  routes.get(CONTRACTING_ENTITIES_PATH, async (c) => {
    const params = new URL(c.req.url).searchParams
    const query = listQuerySchema.safeParse(Object.fromEntries(params))

    if (!query.success || params.getAll('includeArchived').length > 1) {
      return invalidRequest(c)
    }

    const caller = { actor: c.get('actor'), surface: surfaceOf(c.get('credential')) }
    const outcome = await contractingEntities.list(caller, { includeArchived: query.data.includeArchived === 'true' })

    return outcome.kind === 'refused'
      ? contractingEntityRefusal(c, outcome.refusal)
      : c.json({ contractingEntities: outcome.value.map(contractingEntityJson) }, 200)
  })

  return routes
}
