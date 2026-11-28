import { defineConfig } from 'drizzle-kit'

/**
 * Generates SQL migrations from the schema barrel into `src/server/db/migrations`.
 *
 * Generating reads the schema, not the database, so no DATABASE_URL is needed.
 * Migrations are applied by `npm run migrate` (src/server/db/migrate.ts), not by
 * drizzle-kit.
 */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/server/db/schema/index.ts',
  out: './src/server/db/migrations',
  casing: 'snake_case',
  verbose: true,
  strict: true,
})
