import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter } from 'react-router'

import { brand } from '../instance/brand.ts'
import { createApiSectionsSource } from './api/sectionsApi.ts'
import { LumenApp } from './LumenApp.tsx'
import { createRoutes } from './routes.tsx'
import { createApiSessionSource } from './session/apiSessionSource.ts'
import { applyBrand } from './shell/applyBrand.ts'
import './styles.css'

const router = createBrowserRouter(createRoutes())

const sessionSource = createApiSessionSource({
  // Bound, because calling a detached `fetch` throws in some browsers.
  fetch: window.fetch.bind(window),
  redirectTo: (url) => window.location.assign(url),
})

const rootElement = document.getElementById('root')

if (rootElement === null) {
  throw new Error('index.html has no #root element')
}

applyBrand(brand, document.documentElement, document)

createRoot(rootElement).render(
  <StrictMode>
    <LumenApp sessionSource={sessionSource} sectionsSource={createApiSectionsSource()} router={router} />
  </StrictMode>,
)
