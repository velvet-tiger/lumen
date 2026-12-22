import { fileURLToPath } from 'node:url'

import { checkServerInstance } from '../../instance/serverInstance.ts'
import type { ServerInstance } from '../../instance/serverInstance.ts'
import { bookingsExtension } from './bookings.ts'
import { fixtureRecordTypes } from './recordTypes.ts'
import { fixtureSections } from './sections.ts'
import { fixtureSettings } from './settings.ts'

/** The fixture instance with nothing of its own in the database, for tests of an instance that has no migrations. */
export const fixtureInstanceWithoutTables: ServerInstance = {
  settings: fixtureSettings,
  recordTypes: fixtureRecordTypes,
  sections: fixtureSections,
}

/**
 * The neutral instance core tests pass in, so no core test asserts an
 * adopter's facts. It has one table and one extension of its own, so the tests
 * of extensions run against an instance's real shape (VEL-762).
 */
export const fixtureInstance: ServerInstance & { readonly migrationsFolder: string } = {
  ...fixtureInstanceWithoutTables,
  extensions: [bookingsExtension],
  migrationsFolder: fileURLToPath(new URL('./migrations', import.meta.url)),
}

/** The registry core builds from the fixture instance, for services a test makes itself. */
export const FIXTURE_RECORD_TYPES = checkServerInstance(fixtureInstance).recordTypes
