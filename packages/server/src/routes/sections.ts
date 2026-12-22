import { Hono } from 'hono'

import type { ExternalRefProviderDeclaration } from '../externalRefs/provider.ts'
import type { InstanceSections } from '../instance/sections.ts'
import { placedPanelKeys } from '../records/recordLayout.ts'
import type { RecordTypeRegistry } from '../records/recordTypes.ts'
import { describeSections } from '../services/sections.ts'
import { requireCaller } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { noStore, requireSameOriginForCookies } from './requestRules.ts'

/**
 * Section routes: a thin adapter over `services/sections.ts` (VEL-586).
 *
 *   GET   /v1/sections      the instance's rail sections in rail order, the landing section, the names
 *                           of its external reference providers, and the keys of its own panels
 *
 * Like the type list: a live session or an API key, and no caching. The rail
 * is the same for every caller. The provider names tell the UI whether to offer
 * Kelpie's settings, and which references can be refreshed (VEL-763). The panel
 * keys are here so the web can check at sign-in that it has a component for
 * each one, and not when someone opens a record that needs it (ADR-0034).
 */

export const SECTIONS_PATH = '/v1/sections'

export interface SectionRouteDependencies extends SessionCheckDependencies {
  /** The instance's rail. */
  readonly sections: InstanceSections
  readonly externalRefProviders: readonly ExternalRefProviderDeclaration[]
  /** The registered types, whose layouts place the instance's own panels. */
  readonly recordTypes: RecordTypeRegistry
  /** The public origin. Changes made with a session cookie must come from it. */
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

export function sectionRoutes(dependencies: SectionRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  // Built once: the rail cannot change while the server runs.
  const served = {
    ...describeSections(dependencies.sections),
    externalRefProviders: dependencies.externalRefProviders.map((provider) => provider.name),
    panels: placedPanelKeys(dependencies.recordTypes.types.flatMap((type) => type.layout ?? [])),
  }

  // `/*` also matches the bare path in Hono.
  routes.use(`${SECTIONS_PATH}/*`, noStore, requireCaller(dependencies), requireSameOriginForCookies(dependencies.publicOrigin))

  routes.get(SECTIONS_PATH, (c) => c.json(served, 200))

  return routes
}
