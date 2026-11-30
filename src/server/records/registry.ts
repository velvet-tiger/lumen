import { PAGE_TYPE } from './pageType.ts'
import { PERSON_TYPE } from './personType.ts'
import { PROJECT_TYPE } from './projectType.ts'
import { createRecordTypeRegistry } from './recordTypes.ts'
import { SYSTEM_TYPE } from './systemType.ts'
import { VENDOR_TYPE } from './vendorType.ts'

/**
 * The record types Lumen runs with. Adding a type is adding its definition
 * here (ADR-0006).
 *
 * Project (LIT-29), Person (LIT-31), Vendor (LIT-28), System (LIT-30) and
 * Page (LIT-27) are built. Tests that need other shapes build
 * their own registry (`testing/records.ts`).
 */
export const RECORD_TYPES = createRecordTypeRegistry([PROJECT_TYPE, PERSON_TYPE, VENDOR_TYPE, SYSTEM_TYPE, PAGE_TYPE])
