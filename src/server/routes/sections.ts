import { Hono } from 'hono'

import type { InstanceSections } from '../../instance/server/sections.ts'
import { describeSections } from '../services/sections.ts'
import { requireCaller } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { noStore, requireSameOriginForCookies } from './requestRules.ts'

/**
 * Section routes: a thin adapter over `services/sections.ts` (VEL-586).
 *
 *   GET   /v1/sections      the instance's rail sections in rail order, and the landing section
 *
 * Like the type list: a live session or an API key, and no caching. The rail
 * is the same for every caller.
 */

export const SECTIONS_PATH = '/v1/sections'

export interface SectionRouteDependencies extends SessionCheckDependencies {
  /** The instance's rail, from `src/instance/server/sections.ts`. */
  readonly sections: InstanceSections
  /** The workspace that holds every Person, which the People section opens in. */
  readonly personDirectorySlug: string
  /** The public origin. Changes made with a session cookie must come from it. */
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

export function sectionRoutes(dependencies: SectionRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  // Built once: the rail cannot change while the server runs.
  const served = describeSections(dependencies.sections, dependencies.personDirectorySlug)

  // `/*` also matches the bare path in Hono.
  routes.use(`${SECTIONS_PATH}/*`, noStore, requireCaller(dependencies), requireSameOriginForCookies(dependencies.publicOrigin))

  routes.get(SECTIONS_PATH, (c) => c.json(served, 200))

  return routes
}
