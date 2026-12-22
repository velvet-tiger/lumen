import type { LumenCommand } from '../command.ts'
import { parseDatabaseConfig } from '../config.ts'
import { connectDatabase } from './connection.ts'
import { convertLegacyContractingEntities, describeContractingEntityConversion } from './convertContractingEntities.ts'
import { describeContractingEntitySeedOutcome, seedContractingEntities } from './seedContractingEntities.ts'
import { describeTagSeedOutcomes, seedTags } from './seedTags.ts'
import { describeSeedOutcomes, seedWorkspaces } from './seedWorkspaces.ts'

/**
 * The command behind `npm run seed` and `make seed`. Creates the instance's
 * workspaces, their starter tags and the starter contracting entities, if
 * missing. Then converts records that still hold a contracting entity in the
 * form used before ADR-0025.
 */
export const seedCommand: LumenCommand = async ({ instance }) => {
  const { seedWorkspaces: seeds, starterTags, starterContractingEntities, legacyContractingEntities } = instance.settings
  const config = parseDatabaseConfig(process.env)
  const { db, close } = connectDatabase(config.databaseUrl)
  const slugs = seeds.map((seed) => seed.slug)

  try {
    process.stdout.write(`${describeSeedOutcomes(await seedWorkspaces(db, seeds))}\n`)
    process.stdout.write(`${describeTagSeedOutcomes(await seedTags(db, slugs, starterTags))}\n`)
    process.stdout.write(`${describeContractingEntitySeedOutcome(await seedContractingEntities(db, starterContractingEntities))}\n`)
    process.stdout.write(`${describeContractingEntityConversion(await convertLegacyContractingEntities(db, legacyContractingEntities))}\n`)
    return 0
  } finally {
    await close()
  }
}
