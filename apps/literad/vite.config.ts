import { fileURLToPath } from 'node:url'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defaultClientConditions, defineConfig, loadEnv } from 'vite'

const appRoot = fileURLToPath(new URL('./', import.meta.url))

/**
 * Builds and serves the instance's web entry in `apps/literad/src/web`, which mounts
 * core's UI from `@velvet-tiger/lumen-web`.
 *
 * The dev server proxies the API instead of pointing the browser at a second
 * origin, so the UI calls same-origin paths in development exactly as it does
 * in production, where the service serves `dist/web` itself.
 */
export default defineConfig(({ command, mode }) => {
  // `API_PORT`, not `PORT`. A process manager sets `PORT` to the port it wants
  // Vite itself on, and reading that here would point the proxy at Vite.
  const environment = loadEnv(mode, appRoot, 'API_')
  const apiPort = environment.API_PORT

  if (command === 'serve' && (apiPort === undefined || apiPort.length === 0)) {
    throw new Error('API_PORT is not set. Run `make setup`, or copy apps/literad/.env.example to apps/literad/.env.')
  }

  const apiOrigin = `http://localhost:${apiPort}`
  const proxied = ['/v1', '/mcp', '/healthz', '/.well-known/', '/oauth/']

  return {
    root: fileURLToPath(new URL('./src/web', import.meta.url)),
    envDir: appRoot,
    plugins: [react(), tailwindcss()],
    // The package's TypeScript source, not its `dist/`, so an edit shows without a build.
    resolve: { conditions: ['lumen-source', ...defaultClientConditions] },
    build: {
      outDir: fileURLToPath(new URL('./dist/web', import.meta.url)),
      emptyOutDir: true,
    },
    server: {
      port: Number(process.env.WEB_PORT ?? 5173),
      // Refuse rather than silently moving to the next port, which would leave
      // the printed address wrong.
      strictPort: true,
      proxy: Object.fromEntries(proxied.map((path) => [path, { target: apiOrigin, changeOrigin: false }])),
    },
  }
})
