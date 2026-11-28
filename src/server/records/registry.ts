import { createRecordTypeRegistry } from './recordTypes.ts'

/**
 * The record types Lumen runs with.
 *
 * Empty on purpose: the record engine (LIT-20) comes before any type. Page,
 * Vendor, Project, System and Person arrive in LIT-27 to LIT-31, each as a
 * definition added here. Until then every create is refused as
 * `unknown_type`. Tests build their own registry (`testing/records.ts`).
 */
export const RECORD_TYPES = createRecordTypeRegistry([])
