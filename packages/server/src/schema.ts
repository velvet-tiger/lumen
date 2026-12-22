/**
 * The core tables an instance's own table may reference (ADR-0032). This is
 * public API: every export stays stable, so add one only when an instance
 * needs it.
 *
 * It is apart from `index.ts` because drizzle-kit loads it to generate the
 * instance's migrations, and must not load the server to do so.
 *
 * Import a table to reference it, never to read or write it. A query on a core
 * table outside core's own services skips the workspace scope and the audit log.
 */

/** A login. Better Auth calls it a user. It is not a Person, which is a record. */
export { user } from './db/schema/auth.ts'
/** Any item of content. `(id, workspaceId)` is unique, so a table can key a record to its own workspace. */
export { record } from './db/schema/records.ts'
/** The data boundary. A table of workspace-owned rows references it. */
export { workspace } from './db/schema/workspaces.ts'
