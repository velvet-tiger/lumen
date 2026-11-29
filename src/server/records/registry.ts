import { PERSON_TYPE } from './personType.ts'
import { PROJECT_TYPE } from './projectType.ts'
import { createRecordTypeRegistry } from './recordTypes.ts'
import { VENDOR_TYPE } from './vendorType.ts'

/**
 * The record types Lumen runs with. Adding a type is adding its definition
 * here (ADR-0006).
 *
 * Project (LIT-29), Person (LIT-31) and Vendor (LIT-28) are built. Page and
 * System arrive in LIT-27 and LIT-30. Tests that need other shapes build
 * their own registry (`testing/records.ts`).
 */
export const RECORD_TYPES = createRecordTypeRegistry([PROJECT_TYPE, PERSON_TYPE, VENDOR_TYPE])
