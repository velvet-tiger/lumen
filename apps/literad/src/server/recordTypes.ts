import {
  CONTRACT_TYPE,
  CONTROL_TYPE,
  EVIDENCE_TYPE,
  FRAMEWORK_TYPE,
  KELPIE_PROVIDER_NAME,
  OBLIGATION_TYPE,
  PAGE_TYPE,
  PERSON_TYPE,
  PROJECT_TYPE,
  SYSTEM_TYPE,
  VENDOR_TYPE,
} from '@velvet-tiger/lumen-server'
import type { RecordTypeDefinition } from '@velvet-tiger/lumen-server'
import {
  CONTRACT_LAYOUT,
  CONTROL_LAYOUT,
  EVIDENCE_LAYOUT,
  FRAMEWORK_LAYOUT,
  OBLIGATION_LAYOUT,
  PAGE_LAYOUT,
  PERSON_LAYOUT,
  PROJECT_LAYOUT,
  SYSTEM_LAYOUT,
  VENDOR_LAYOUT,
} from './layouts.ts'

/**
 * The record types this instance registers, in the order the types API lists
 * them (ADR-0006, ADR-0020). Choose from the core types and add the
 * instance's own. Core builds the registry from this list, and the registry
 * refuses a bad definition at start-up.
 *
 * Keep the Person type: owners are always Persons.
 *
 * The external references each type takes are the instance's choice
 * (VEL-557, ADR-0026): a Vendor points at its Kelpie company, and a Project
 * at its Kelpie deals, opportunities and partnerships. No type points at a
 * Kelpie person.
 */
export const instanceRecordTypes: readonly RecordTypeDefinition[] = [
  {
    ...PROJECT_TYPE,
    layout: PROJECT_LAYOUT,
    externalRefs: [
      { provider: KELPIE_PROVIDER_NAME, objectType: 'deal', label: 'Kelpie deal' },
      { provider: KELPIE_PROVIDER_NAME, objectType: 'opportunity', label: 'Kelpie opportunity' },
      { provider: KELPIE_PROVIDER_NAME, objectType: 'partnership', label: 'Kelpie partnership' },
    ],
  },
  { ...PERSON_TYPE, layout: PERSON_LAYOUT },
  { ...VENDOR_TYPE, layout: VENDOR_LAYOUT, externalRefs: [{ provider: KELPIE_PROVIDER_NAME, objectType: 'company', label: 'Kelpie company', limit: 1 }] },
  { ...CONTRACT_TYPE, layout: CONTRACT_LAYOUT },
  { ...SYSTEM_TYPE, layout: SYSTEM_LAYOUT },
  { ...PAGE_TYPE, layout: PAGE_LAYOUT },
  { ...FRAMEWORK_TYPE, layout: FRAMEWORK_LAYOUT },
  { ...OBLIGATION_TYPE, layout: OBLIGATION_LAYOUT },
  { ...CONTROL_TYPE, layout: CONTROL_LAYOUT },
  { ...EVIDENCE_TYPE, layout: EVIDENCE_LAYOUT },
]
