import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { configDefaults, defineConfig } from 'vitest/config'

import { fixtureInstancePath } from './src/server/testing/fixtureInstance/redirect.ts'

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
 * Sends core server code's imports of the instance contract to the fixture
 * instance in `src/server/testing/fixtureInstance/`, so core tests never assert
 * an adopter's facts (ADR-0020, VEL-588).
 */
function fixtureInstance(): Plugin {
  // Vite resolves an import twice: once in the importer's transform, and again,
  // with no importer, when the runner loads the URL. A fixture file's import of
  // the real instance file carries this query, so the second pass keeps it.
  const ORIGINAL = 'lumen-instance-original'

  return {
    name: 'lumen-fixture-instance',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })

      if (resolved === null || resolved.external === true || source.includes(ORIGINAL)) {
        return resolved
      }

      const [target = resolved.id] = resolved.id.split('?')
      const fixture = fixtureInstancePath(target, importer?.split('?')[0])

      if (fixture !== undefined) {
        return fixture
      }

      // An instance file a fixture replaces, imported from the fixture itself.
      return fixtureInstancePath(target, undefined) === undefined ? resolved : `${target}?${ORIGINAL}`
    },
  }
}

/**
 * Three projects. `server` runs core server tests in Node against real
 * Postgres, with the fixture instance. `instance` runs the adopter's own
 * instance tests against the real instance files. `web` renders the UI in
 * jsdom and touches no database or network.
 */
export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        plugins: [fixtureInstance()],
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
