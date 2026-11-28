import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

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

export default defineConfig({
  test: {
    include: ['src/server/**/*.test.ts'],
    environment: 'node',
    // Tests make real round trips to Postgres in Docker. The first file in a
    // worker also creates and migrates a database, which takes a few seconds.
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
})
