import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter } from 'react-router'

import { createApiSectionsSource } from './api/sectionsApi.ts'
import { applyBrand } from './brand/applyBrand.ts'
import { parseBrand } from './brand/brand.ts'
import type { Brand } from './brand/brand.ts'
import { LumenApp } from './LumenApp.tsx'
import type { InstanceComponents } from './instance/componentTypes.ts'
import { parseInstanceComponents } from './instance/instanceComponents.ts'
import { createRoutes } from './routes.tsx'
import { createApiSessionSource } from './session/apiSessionSource.ts'

export type MountLumenOptions = {
  readonly brand: Brand
  /** The instance's own screens, by the key a section of its rail shows (ADR-0034). */
  readonly screens?: InstanceComponents['screens']
  /** The instance's own record panels, by the key a type's layout places as `panel:<key>`. */
  readonly panels?: InstanceComponents['panels']
}

/**
 * Starts the UI for an instance, in the page's `#root` element. Checks the
 * brand, the screens and the panels first, so a bad one renders nothing and is
 * named. Call it once, from the browser entry file, which also imports this package's
 * `styles.css`.
 */
export function mountLumen(options: MountLumenOptions): void {
  const brand = parseBrand(options.brand)
  const { screens = {}, panels = {} } = options
  const components = parseInstanceComponents({ screens, panels })
  const rootElement = document.getElementById('root')

  if (rootElement === null) {
    throw new Error('index.html has no #root element')
  }

  const router = createBrowserRouter(createRoutes())
  const sessionSource = createApiSessionSource({
    // Bound, because calling a detached `fetch` throws in some browsers.
    fetch: window.fetch.bind(window),
    redirectTo: (url) => window.location.assign(url),
  })

  applyBrand(brand, document.documentElement, document)

  createRoot(rootElement).render(
    <StrictMode>
      <LumenApp brand={brand} sessionSource={sessionSource} sectionsSource={createApiSectionsSource()} router={router} components={components} />
    </StrictMode>,
  )
}
