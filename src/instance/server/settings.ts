import { parseServerInstanceSettings } from '../../server/instance/settings.ts'
import type { ServerInstanceSettings } from '../../server/instance/settings.ts'

export { parseServerInstanceSettings } from '../../server/instance/settings.ts'
export type { SeedWorkspace, ServerInstanceSettings, StarterContractingEntity } from '../../server/instance/settings.ts'

/*
 * This instance's server settings (ADR-0020). Core owns their shape and the
 * check in `src/server/instance/settings.ts`. This file holds plain values
 * only, so core record types can read it without an import cycle. The record
 * types an instance registers are in `recordTypes.ts`, beside it.
 */

/**
 * Literad's instance (plan §3, decisions 2 and 34). Company holds every
 * Person. Literad and Nextrad are separate legal entities with no parent.
 */
export const serverInstance: ServerInstanceSettings = parseServerInstanceSettings({
  seedWorkspaces: [
    { slug: 'company', name: 'Company' },
    { slug: 'nextrad', name: 'Nextrad' },
    { slug: 'literad', name: 'Literad' },
  ],
  personDirectorySlug: 'company',
  starterTags: ['HR', 'IT', 'Software engineering', 'Finance', 'Legal', 'Clinical operations', 'Sales and marketing'],
  starterContractingEntities: [
    { key: 'literad', name: 'Literad' },
    { key: 'nextrad', name: 'Nextrad' },
  ],
  // Before ADR-0025 a record held one value, and `both` meant each entity.
  legacyContractingEntities: { literad: ['literad'], nextrad: ['nextrad'], both: ['literad', 'nextrad'] },
})
