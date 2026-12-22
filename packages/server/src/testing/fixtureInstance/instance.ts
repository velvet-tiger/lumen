import { fileURLToPath } from 'node:url'

import { KELPIE_PROVIDER } from '../../externalRefs/instanceProvider.ts'
import { checkServerInstance } from '../../instance/serverInstance.ts'
import type { ServerInstance } from '../../instance/serverInstance.ts'
import { bookingsExtension } from './bookings.ts'
import { EXAMPLE_DESK_DECLARATION, exampleDeskProvider } from './exampleDesk.ts'
import { fixtureRecordTypes } from './recordTypes.ts'
import { fixtureSections } from './sections.ts'
import { fixtureSettings } from './settings.ts'

/** The fixture instance with nothing of its own in the database, for tests of an instance that has no migrations. */
export const fixtureInstanceWithoutTables: ServerInstance = {
  settings: fixtureSettings,
  recordTypes: fixtureRecordTypes,
  sections: fixtureSections,
  externalRefProviders: [KELPIE_PROVIDER, exampleDeskProvider],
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

/** The same instance with a System that points at the example desk, for tests of an instance's own provider. */
const deskRecordTypes = fixtureRecordTypes.map((type) =>
  type.name === 'system'
    ? {
        ...type,
        externalRefs: [
          { provider: EXAMPLE_DESK_DECLARATION.name, objectType: 'ticket', label: 'Desk ticket' },
          { provider: EXAMPLE_DESK_DECLARATION.name, objectType: 'queue', label: 'Desk queue', limit: 1 },
        ],
      }
    : type,
)

/** An instance that lists only its own provider. Kelpie is off. */
export const fixtureInstanceWithoutKelpie: ServerInstance = { ...fixtureInstance, recordTypes: deskRecordTypes, externalRefProviders: [exampleDeskProvider] }

/** An instance that names no external reference provider at all. */
export const fixtureInstanceWithoutProviders: ServerInstance = { ...fixtureInstance, externalRefProviders: undefined }

/** The registry core builds from the fixture instance, for services a test makes itself. */
export const FIXTURE_RECORD_TYPES = checkServerInstance(fixtureInstance).recordTypes
