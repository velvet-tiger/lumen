import { fileURLToPath } from 'node:url'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

const repositoryRoot = fileURLToPath(new URL('./', import.meta.url))

/**
 * Builds and serves the instance's web entry in `src/instance/web`, which mounts
 * core's UI from `src/web`.
 *
 * The dev server proxies the API instead of pointing the browser at a second
 * origin, so the UI calls same-origin paths in development exactly as it does
 * in production, where the service serves `dist/web` itself.
 */
export default defineConfig(({ command, mode }) => {
  // `API_PORT`, not `PORT`. A process manager sets `PORT` to the port it wants
  // Vite itself on, and reading that here would point the proxy at Vite.
  const environment = loadEnv(mode, repositoryRoot, 'API_')
  const apiPort = environment.API_PORT

  if (command === 'serve' && (apiPort === undefined || apiPort.length === 0)) {
    throw new Error('API_PORT is not set. Run `make setup`, or copy .env.example to .env.')
  }

  const apiOrigin = `http://localhost:${apiPort}`
  const proxied = ['/v1', '/mcp', '/healthz', '/.well-known/', '/oauth/']

  return {
    root: fileURLToPath(new URL('./src/instance/web', import.meta.url)),
    envDir: repositoryRoot,
    plugins: [react(), tailwindcss()],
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
