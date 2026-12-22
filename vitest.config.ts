import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import react from '@vitejs/plugin-react'
import { configDefaults, defineConfig } from 'vitest/config'

/**
 * Integration tests need TEST_DATABASE_URL. Locally it comes from `.env`, with
 * the port `make up` resolved layered over it in `.env.local`. In CI it comes
 * from the environment, where neither file exists.
 *
 * `.env.local` is read first because `loadEnvFile` keeps the first value it
 * sees. A variable already in the environment beats both.
 */
const environmentFile = fileURLToPath(new URL('./.env', import.meta.url))
const localEnvironmentFile = fileURLToPath(new URL('./.env.local', import.meta.url))

if (existsSync(localEnvironmentFile)) {
  process.loadEnvFile(localEnvironmentFile)
}

if (existsSync(environmentFile)) {
  process.loadEnvFile(environmentFile)
}

/**
 * Three projects. `server` runs core server tests in Node against real
 * Postgres, with the fixture instance they pass in. `instance` runs the
 * adopter's own tests against the real instance files. `web` renders the UI in
 * jsdom and touches no database or network.
 */
export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'server',
          include: ['src/server/**/*.test.ts'],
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
          include: ['src/instance/server/**/*.test.ts'],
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
          include: ['src/web/**/*.test.ts', 'src/web/**/*.test.tsx', 'src/instance/**/*.test.ts', 'src/instance/**/*.test.tsx'],
          exclude: [...configDefaults.exclude, 'src/instance/server/**'],
          environment: 'jsdom',
          setupFiles: ['src/web/testing/setup.ts'],
        },
      },
    ],
  },
})
