import { fileURLToPath } from 'node:url'

import { checkServerInstance } from '../../instance/serverInstance.ts'
import type { ServerInstance } from '../../instance/serverInstance.ts'
import { fixtureRecordTypes } from './recordTypes.ts'
import { fixtureSections } from './sections.ts'
import { fixtureSettings } from './settings.ts'

/**
 * The neutral instance core tests pass in, so no core test asserts an
 * adopter's facts. Its migrations folder is empty, so core tests run against
 * core's tables only.
 */
export const fixtureInstance: ServerInstance & { readonly migrationsFolder: string } = {
  settings: fixtureSettings,
  recordTypes: fixtureRecordTypes,
  sections: fixtureSections,
  migrationsFolder: fileURLToPath(new URL('./migrations', import.meta.url)),
}

/** The registry core builds from the fixture instance, for services a test makes itself. */
export const FIXTURE_RECORD_TYPES = checkServerInstance(fixtureInstance).recordTypes
