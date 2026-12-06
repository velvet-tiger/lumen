import { CONTRACT_TYPE } from '../../records/contractType.ts'
import { CONTROL_TYPE } from '../../records/controlType.ts'
import { EVIDENCE_TYPE } from '../../records/evidenceType.ts'
import { FRAMEWORK_TYPE } from '../../records/frameworkType.ts'
import { OBLIGATION_TYPE } from '../../records/obligationType.ts'
import { PAGE_TYPE } from '../../records/pageType.ts'
import { PERSON_TYPE } from '../../records/personType.ts'
import { PROJECT_TYPE } from '../../records/projectType.ts'
import type { RecordTypeDefinition } from '../../records/recordTypes.ts'
import { SYSTEM_TYPE } from '../../records/systemType.ts'
import { VENDOR_TYPE } from '../../records/vendorType.ts'

/** The fixture instance registers every core type. Core tests read it in place of `src/instance/server/recordTypes.ts`. */
export const instanceRecordTypes: readonly RecordTypeDefinition[] = [
  PROJECT_TYPE,
  PERSON_TYPE,
  VENDOR_TYPE,
  CONTRACT_TYPE,
  SYSTEM_TYPE,
  PAGE_TYPE,
  FRAMEWORK_TYPE,
  OBLIGATION_TYPE,
  CONTROL_TYPE,
  EVIDENCE_TYPE,
]
