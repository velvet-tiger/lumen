import { parseServerInstanceSettings } from '../../../instance/server/settings.ts'
import type { ServerInstanceSettings } from '../../../instance/server/settings.ts'

export { parseServerInstanceSettings } from '../../../instance/server/settings.ts'
export type { ContractingEntities, SeedWorkspace, ServerInstanceSettings } from '../../../instance/server/settings.ts'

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
  contractingEntities: {
    values: ['north', 'south', 'both'],
    vendorFieldDescription: 'North and South are separate legal entities. Both means each holds a contract.',
    pageFieldDescription: 'For a policy: the legal entity it binds.',
  },
})
