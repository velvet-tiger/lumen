import { instanceRecordTypes } from '../../instance/server/recordTypes.ts'
import { createRecordTypeRegistry } from './recordTypes.ts'

/**
 * The record types Lumen runs with: the list the instance declares in
 * `src/instance/server/recordTypes.ts` (ADR-0006, ADR-0020).
 *
 * Tests that need other shapes build their own registry (`testing/records.ts`).
 */
export const RECORD_TYPES = createRecordTypeRegistry(instanceRecordTypes)
