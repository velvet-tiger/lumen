import type { ServerInstanceSettings } from '@velvet-tiger/lumen-server'

/**
 * Literad's instance (plan §3, decisions 2 and 34). Literad and Nextrad are
 * separate legal entities with no parent. Core checks these values at start-up
 * (ADR-0032).
 */
export const instanceSettings: ServerInstanceSettings = {
  seedWorkspaces: [
    { slug: 'company', name: 'Company' },
    { slug: 'nextrad', name: 'Nextrad' },
    { slug: 'literad', name: 'Literad' },
  ],
  starterTags: ['HR', 'IT', 'Software engineering', 'Finance', 'Legal', 'Clinical operations', 'Sales and marketing'],
  starterContractingEntities: [
    { key: 'literad', name: 'Literad' },
    { key: 'nextrad', name: 'Nextrad' },
  ],
  // Before ADR-0025 a record held one value, and `both` meant each entity.
  legacyContractingEntities: { literad: ['literad'], nextrad: ['nextrad'], both: ['literad', 'nextrad'] },
}
