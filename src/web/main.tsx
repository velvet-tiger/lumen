import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter } from 'react-router'

import { LumenApp } from './LumenApp.tsx'
import { createRoutes } from './routes.tsx'
import { createPlaceholderSessionSource } from './session/placeholderSessionSource.ts'
import './styles.css'

const router = createBrowserRouter(createRoutes())

// TODO(LIT-12, LIT-15): swap for a session source backed by `/v1` once
// sign-in and workspaces exist. The placeholder enforces no isolation.
const sessionSource = createPlaceholderSessionSource()

const rootElement = document.getElementById('root')

if (rootElement === null) {
  throw new Error('index.html has no #root element')
}

createRoot(rootElement).render(
  <StrictMode>
    <LumenApp sessionSource={sessionSource} router={router} />
  </StrictMode>,
)
