/**
 * This instance's own database tables (ADR-0020 step 6). It holds none.
 *
 * Instances add record types, not tables. A new type needs no migration,
 * because one `record` table holds every type (ADR-0006). Add a table here
 * only when the instance truly needs one that a record type cannot hold.
 *
 * `make db-generate-instance` generates this file's migrations into
 * `src/instance/server/db/migrations/`, and `make migrate` applies them after
 * core's, recorded in a table of their own. See docs/customisation/server.md.
 *
 * A table here may import a core table from `src/server/db/schema/` to
 * reference it. Never re-export a core table from this file: drizzle-kit
 * generates every table a schema file exports, so a re-exported core table
 * would be created a second time in the instance's migrations.
 */
export {}
