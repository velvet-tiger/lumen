import { CONTRACT_TYPE } from '../../records/contractType.ts'
import { CONTROL_TYPE } from '../../records/controlType.ts'
import { EVIDENCE_TYPE } from '../../records/evidenceType.ts'
import { FRAMEWORK_TYPE } from '../../records/frameworkType.ts'
import { OBLIGATION_TYPE } from '../../records/obligationType.ts'
import { PAGE_TYPE } from '../../records/pageType.ts'
import { PERSON_TYPE } from '../../records/personType.ts'
import { PROJECT_TYPE } from '../../records/projectType.ts'
import type { RecordLayout } from '../../records/recordLayout.ts'
import type { RecordTypeDefinition } from '../../records/recordTypes.ts'
import { SYSTEM_TYPE } from '../../records/systemType.ts'
import { VENDOR_TYPE } from '../../records/vendorType.ts'

/** The default order under two headings, with a panel of the instance's own beside the links (ADR-0034). */
const PROJECT_LAYOUT: RecordLayout = {
  sections: [
    { columns: [['status', 'owner', 'tags', 'reviewBy', 'field:summary', 'field:documentationLinks', 'updated', 'body', 'links', 'attachments', 'history']] },
    { heading: 'Places', columns: [['panel:record-bookings']] },
  ],
}

/** The fixture instance registers every core type. A Project's page has a panel of the instance's own. */
export const fixtureRecordTypes: readonly RecordTypeDefinition[] = [
  { ...PROJECT_TYPE, layout: PROJECT_LAYOUT },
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
