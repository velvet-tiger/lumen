import { PERSON_TYPE } from './personType.ts'
import { PROJECT_TYPE } from './projectType.ts'
import { createRecordTypeRegistry } from './recordTypes.ts'

/**
 * The record types Lumen runs with. Adding a type is adding its definition
 * here (ADR-0006).
 *
 * Project (LIT-29) is built. Person is a placeholder with name and email
 * only, so records can have owners; the full type is LIT-31. Page, Vendor
 * and System arrive in LIT-27, LIT-28 and LIT-30. Tests that need other
 * shapes build their own registry (`testing/records.ts`).
 */
export const RECORD_TYPES = createRecordTypeRegistry([PROJECT_TYPE, PERSON_TYPE])
