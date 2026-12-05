import { parseServerInstanceSettings } from '../../instance/settings.ts'
import type { ServerInstanceSettings } from '../../instance/settings.ts'

export { parseServerInstanceSettings } from '../../instance/settings.ts'
export type { SeedWorkspace, ServerInstanceSettings, StarterContractingEntity } from '../../instance/settings.ts'

/**
 * The fixture instance's server settings, which core tests read in place of
 * `src/instance/server/settings.ts` (see `redirect.ts`). The names are made up
 * and belong to no adopter. Head office holds every Person.
 */
export const serverInstance: ServerInstanceSettings = parseServerInstanceSettings({
  seedWorkspaces: [
    { slug: 'head-office', name: 'Head office' },
    { slug: 'north', name: 'North' },
    { slug: 'south', name: 'South' },
  ],
  personDirectorySlug: 'head-office',
  starterTags: ['Facilities', 'Procurement', 'Research'],
  starterContractingEntities: [
    { key: 'north', name: 'North' },
    { key: 'south', name: 'South' },
  ],
  legacyContractingEntities: { north: ['north'], south: ['south'], both: ['north', 'south'] },
})
