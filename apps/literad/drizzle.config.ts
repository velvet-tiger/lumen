import { defineConfig } from 'drizzle-kit'

/**
 * Generates SQL migrations from the instance's own schema into
 * `apps/literad/src/server/db/migrations` (ADR-0020 step 6).
 *
 * Core's migrations stay one sequence in `packages/server/src/db/migrations`, owned by
 * upstream, so an instance migration never takes a number a later core
 * release uses. `npm run migrate` applies core's folder first, then this one,
 * each recorded in its own table (packages/server/src/db/migrations.ts).
 */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/server/db/schema.ts',
  out: './src/server/db/migrations',
  casing: 'snake_case',
  verbose: true,
  strict: true,
})
