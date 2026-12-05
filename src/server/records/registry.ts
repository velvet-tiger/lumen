import { instanceRecordTypes } from '../../instance/server/recordTypes.ts'
import { EXTERNAL_REF_PROVIDER_DECLARATIONS } from '../externalRefs/providers.ts'
import { createRecordTypeRegistry } from './recordTypes.ts'

/**
 * The record types Lumen runs with: the list the instance declares in
 * `src/instance/server/recordTypes.ts` (ADR-0006, ADR-0020), checked against
 * the external reference providers Lumen has (ADR-0026).
 *
 * Tests that need other shapes build their own registry (`testing/records.ts`).
 */
export const RECORD_TYPES = createRecordTypeRegistry(instanceRecordTypes, EXTERNAL_REF_PROVIDER_DECLARATIONS)
