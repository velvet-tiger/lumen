import type { ServerInstanceSettings } from '../../instance/settings.ts'

/**
 * The fixture instance's settings. The names are made up and belong to no
 * adopter.
 */
export const fixtureSettings: ServerInstanceSettings = {
  seedWorkspaces: [
    { slug: 'head-office', name: 'Head office' },
    { slug: 'north', name: 'North' },
    { slug: 'south', name: 'South' },
  ],
  starterTags: ['Facilities', 'Procurement', 'Research'],
  starterContractingEntities: [
    { key: 'north', name: 'North' },
    { key: 'south', name: 'South' },
  ],
  legacyContractingEntities: { north: ['north'], south: ['south'], both: ['north', 'south'] },
}
