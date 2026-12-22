/**
 * This instance's own database tables (ADR-0020 step 6). It holds none.
 *
 * Instances add record types, not tables. A new type needs no migration,
 * because one `record` table holds every type (ADR-0006). Add a table here
 * only when the instance truly needs one that a record type cannot hold.
 *
 * `make db-generate-instance` generates this file's migrations into
 * `apps/literad/src/server/db/migrations/`, and `make migrate` applies them after
 * core's, recorded in a table of their own. See docs/customisation/server.md.
 *
 * A table here may import a core table from `@velvet-tiger/lumen-server/schema`
 * to reference it, and from nowhere else in core. Never re-export a core table
 * from this file: drizzle-kit generates every table a schema file exports, so a
 * re-exported core table would be created a second time in the instance's
 * migrations.
 *
 * Start each table's name with the instance's name, so a later core table
 * cannot clash with it. A table of workspace-owned rows carries a
 * `workspace_id`, and is read and written only through an extension, which
 * keeps one workspace's rows from another. See "Add routes and tools of the
 * instance's own" in the guide. Instance migrations run as the application role
 * with no guard, so they must never alter or drop a core table, column,
 * constraint or trigger: core's append-only audit log, immutable revisions and
 * owner trigger depend on them.
 */
export {}
