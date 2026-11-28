import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter } from 'react-router'

import { LumenApp } from './LumenApp.tsx'
import { createRoutes } from './routes.tsx'
import { createApiSessionSource } from './session/apiSessionSource.ts'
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

createRoot(rootElement).render(
  <StrictMode>
    <LumenApp sessionSource={sessionSource} router={router} />
  </StrictMode>,
)
