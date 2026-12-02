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
 * The server's whole instance contract (ADR-0020). Core server code takes its
 * instance from here and never names a workspace, record type or section.
 *
 * Loading this module checks the settings and the sections. The record types
 * are checked when the registry in `src/server/records/registry.ts` builds from
 * them, which the server also does on import. A bad instance file therefore
 * stops the server before it listens.
 */
export const serverInstanceContract: ServerInstanceContract = {
  settings: serverInstance,
  recordTypes: instanceRecordTypes,
  sections: instanceSections,
}
