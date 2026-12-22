import { fileURLToPath } from 'node:url'

import { KELPIE_PROVIDER } from '@velvet-tiger/lumen-server'
import type { ServerInstance } from '@velvet-tiger/lumen-server'
import { instanceRecordTypes } from './recordTypes.ts'
import { instanceSections } from './sections.ts'
import { instanceSettings } from './settings.ts'

/**
 * Literad's instance, as the entry files beside this one pass it to core
 * (ADR-0032). Core checks every part at start-up, so nothing here does.
 */
export const instance: ServerInstance = {
  settings: instanceSettings,
  recordTypes: instanceRecordTypes,
  sections: instanceSections,
  externalRefProviders: [KELPIE_PROVIDER],
  migrationsFolder: fileURLToPath(new URL('./db/migrations', import.meta.url)),
}
