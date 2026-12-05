import { CONTROL_TYPE } from '../../server/records/controlType.ts'
import { EVIDENCE_TYPE } from '../../server/records/evidenceType.ts'
import { FRAMEWORK_TYPE } from '../../server/records/frameworkType.ts'
import { OBLIGATION_TYPE } from '../../server/records/obligationType.ts'
import { PAGE_TYPE } from '../../server/records/pageType.ts'
import { PERSON_TYPE } from '../../server/records/personType.ts'
import { PROJECT_TYPE } from '../../server/records/projectType.ts'
import type { RecordTypeDefinition } from '../../server/records/recordTypes.ts'
import { SYSTEM_TYPE } from '../../server/records/systemType.ts'
import { VENDOR_TYPE } from '../../server/records/vendorType.ts'

/**
 * The record types this instance registers, in the order the types API lists
 * them (ADR-0006, ADR-0020). Choose from the core types and add the
 * instance's own. Core builds the registry from this list, and the registry
 * refuses a bad definition at start-up.
 *
 * Keep the Person type: owners are always Persons.
 */
export const instanceRecordTypes: readonly RecordTypeDefinition[] = [
  PROJECT_TYPE,
  PERSON_TYPE,
  VENDOR_TYPE,
  SYSTEM_TYPE,
  PAGE_TYPE,
  FRAMEWORK_TYPE,
  OBLIGATION_TYPE,
  CONTROL_TYPE,
  EVIDENCE_TYPE,
]
