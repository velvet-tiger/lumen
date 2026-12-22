import { RouterProvider } from 'react-router'
import type { DataRouter } from 'react-router'

import type { SectionsSource } from './api/sectionsApi.ts'
import type { Brand } from './brand/brand.ts'
import { BrandContext } from './brand/brandContext.ts'
import type { InstanceComponents } from './instance/componentTypes.ts'
import { InstanceComponentsContext, NO_COMPONENTS } from './instance/instanceComponents.ts'
import type { SessionSource } from './session/session.ts'
import { SessionSourceContext } from './session/sessionContext.ts'
import { SectionsSourceContext } from './shell/sectionsSourceContext.ts'

export type LumenAppProps = {
  readonly brand: Brand
  readonly sessionSource: SessionSource
  /** Where the signed-in screens read the rail sections. */
  readonly sectionsSource: SectionsSource
  readonly router: DataRouter
  /** The instance's own screens and panels, already checked. None by default. */
  readonly components?: InstanceComponents
}

/**
 * The app root. Everything it needs comes from outside: `mountLumen` passes
 * the instance's brand and the real router and sources, and tests pass a
 * fixture brand, a memory router and fake sources.
 */
export function LumenApp({ brand, sessionSource, sectionsSource, router, components = NO_COMPONENTS }: LumenAppProps) {
  return (
    <BrandContext value={brand}>
      <SessionSourceContext value={sessionSource}>
        <SectionsSourceContext value={sectionsSource}>
          <InstanceComponentsContext value={components}>
            <RouterProvider router={router} />
          </InstanceComponentsContext>
        </SectionsSourceContext>
      </SessionSourceContext>
    </BrandContext>
  )
}
