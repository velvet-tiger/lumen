import { defineConfig } from 'drizzle-kit'

/**
 * Generates SQL migrations from the schema barrel into `packages/server/src/db/migrations`.
 *
 * Generating reads the schema, not the database, so no DATABASE_URL is needed.
 * Migrations are applied by `npm run migrate` (packages/server/src/db/migrate.ts), not by
 * drizzle-kit.
 */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './src/db/migrations',
  casing: 'snake_case',
  verbose: true,
  strict: true,
})
