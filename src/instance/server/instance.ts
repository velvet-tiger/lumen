import type { RecordTypeDefinition } from '../../server/records/recordTypes.ts'
import { instanceRecordTypes } from './recordTypes.ts'
import { serverInstance } from './settings.ts'
import type { ServerInstanceSettings } from './settings.ts'
import { instanceSections } from './sections.ts'
import type { InstanceSections } from './sections.ts'

/** The three parts of the server's instance contract (ADR-0020). */
export type ServerInstanceContract = {
  readonly settings: ServerInstanceSettings
  readonly recordTypes: readonly RecordTypeDefinition[]
  readonly sections: InstanceSections
}

/**
 * The server's whole instance contract (ADR-0020), gathered here so the server
 * checks every part at start-up. Loading this module checks the settings and
 * the sections. The registry in `src/server/records/registry.ts` checks the
 * record types when it builds from them, which the server also does on import.
 *
 * Core server code still imports `settings.ts` and `recordTypes.ts` directly.
 */
export const serverInstanceContract: ServerInstanceContract = {
  settings: serverInstance,
  recordTypes: instanceRecordTypes,
  sections: instanceSections,
}
