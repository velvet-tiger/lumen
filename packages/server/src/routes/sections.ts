import { Hono } from 'hono'

import type { ExternalRefProviderDeclaration } from '../externalRefs/provider.ts'
import type { InstanceSections } from '../instance/sections.ts'
import { describeSections } from '../services/sections.ts'
import { requireCaller } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { noStore, requireSameOriginForCookies } from './requestRules.ts'

/**
 * Section routes: a thin adapter over `services/sections.ts` (VEL-586).
 *
 *   GET   /v1/sections      the instance's rail sections in rail order, the landing section, and the
 *                           names of its external reference providers
 *
 * Like the type list: a live session or an API key, and no caching. The rail
 * is the same for every caller. The provider names tell the UI whether to offer
 * Kelpie's settings, and which references can be refreshed (VEL-763).
 */

export const SECTIONS_PATH = '/v1/sections'

export interface SectionRouteDependencies extends SessionCheckDependencies {
  /** The instance's rail. */
  readonly sections: InstanceSections
  readonly externalRefProviders: readonly ExternalRefProviderDeclaration[]
  /** The public origin. Changes made with a session cookie must come from it. */
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

export function sectionRoutes(dependencies: SectionRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  // Built once: the rail cannot change while the server runs.
  const served = { ...describeSections(dependencies.sections), externalRefProviders: dependencies.externalRefProviders.map((provider) => provider.name) }

  // `/*` also matches the bare path in Hono.
  routes.use(`${SECTIONS_PATH}/*`, noStore, requireCaller(dependencies), requireSameOriginForCookies(dependencies.publicOrigin))

  routes.get(SECTIONS_PATH, (c) => c.json(served, 200))

  return routes
}
