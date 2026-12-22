import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import react from '@vitejs/plugin-react'
import { defaultClientConditions, defaultServerConditions } from 'vite'
import { configDefaults, defineConfig } from 'vitest/config'

/**
 * Integration tests need TEST_DATABASE_URL. Locally it comes from the app's `.env`, with
 * the port `make up` resolved layered over it in `.env.local`. In CI it comes
 * from the environment, where neither file exists.
 *
 * `.env.local` is read first because `loadEnvFile` keeps the first value it
 * sees. A variable already in the environment beats both.
 */
const environmentFile = fileURLToPath(new URL('./apps/literad/.env', import.meta.url))
const localEnvironmentFile = fileURLToPath(new URL('./apps/literad/.env.local', import.meta.url))

if (existsSync(localEnvironmentFile)) {
  process.loadEnvFile(localEnvironmentFile)
}

if (existsSync(environmentFile)) {
  process.loadEnvFile(environmentFile)
}

/**
 * Three projects. `server` runs core server tests in Node against real
 * Postgres, with the fixture instance they pass in, and the tests of the
 * scripts at the repository root and of the OAuth provider fork. `instance` runs the
 * adopter's own tests against the real instance files. `web` renders the UI in
 * jsdom and touches no database or network.
 *
 * One config for the whole repository. The name of a worker's test database
 * holds only the Vitest pool id, so two runs at once would share databases.
 */
export default defineConfig({
  // The packages' TypeScript source, not their `dist/`. The second list is for
  // the Node projects. It leaves out `module`, as Vitest does by default.
  resolve: { conditions: ['lumen-source', ...defaultClientConditions] },
  ssr: { resolve: { conditions: ['lumen-source', ...defaultServerConditions.filter((condition) => condition !== 'module')] } },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'server',
          include: ['*.test.ts', 'packages/better-auth-oauth-provider/*.test.ts', 'packages/server/src/**/*.test.ts'],
          environment: 'node',
          // Tests make real round trips to Postgres in Docker. The first file in a
          // worker also creates and migrates a database, which takes a few seconds.
          testTimeout: 20_000,
          hookTimeout: 60_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'instance',
          include: ['apps/literad/src/server/**/*.test.ts'],
          environment: 'node',
          testTimeout: 20_000,
          hookTimeout: 60_000,
        },
      },
      {
        extends: true,
        plugins: [react()],
        test: {
          name: 'web',
          include: ['packages/web/src/**/*.test.ts', 'packages/web/src/**/*.test.tsx', 'apps/literad/src/**/*.test.ts', 'apps/literad/src/**/*.test.tsx'],
          exclude: [...configDefaults.exclude, 'apps/literad/src/server/**'],
          environment: 'jsdom',
          setupFiles: ['packages/web/src/testing/setup.ts'],
        },
      },
    ],
  },
})
