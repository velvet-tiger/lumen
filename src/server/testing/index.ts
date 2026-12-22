/**
 * What an instance's tests use from core (ADR-0032). This is public API:
 * every export stays stable, so add one only when an instance needs it.
 */

export { migrateScratchDatabase } from './migrateScratchDatabase.ts'
export type { ScratchMigration } from './migrateScratchDatabase.ts'
