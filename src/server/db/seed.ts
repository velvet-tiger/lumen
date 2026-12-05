import { ConfigError, parseDatabaseConfig } from '../config.ts'
import { connectDatabase } from './connection.ts'
import {
  convertLegacyContractingEntities,
  describeContractingEntityConversion,
  MissingContractingEntityError,
  UnmappedContractingEntityError,
} from './convertContractingEntities.ts'
import { describeContractingEntitySeedOutcome, seedContractingEntities } from './seedContractingEntities.ts'
import { describeTagSeedOutcomes, seedTags } from './seedTags.ts'
import { describeSeedOutcomes, seedWorkspaces } from './seedWorkspaces.ts'

/**
 * Entry point for `npm run seed` and `make seed`. Creates the instance's
 * workspaces, their starter tags and the starter contracting entities, if
 * missing. Then converts records that still hold a contracting entity in the
 * form used before ADR-0025.
 */
async function main(): Promise<void> {
  const config = parseDatabaseConfig(process.env)
  const connection = connectDatabase(config.databaseUrl)

  try {
    process.stdout.write(`${describeSeedOutcomes(await seedWorkspaces(connection.db))}\n`)
    process.stdout.write(`${describeTagSeedOutcomes(await seedTags(connection.db))}\n`)
    process.stdout.write(`${describeContractingEntitySeedOutcome(await seedContractingEntities(connection.db))}\n`)
    process.stdout.write(`${describeContractingEntityConversion(await convertLegacyContractingEntities(connection.db))}\n`)
  } finally {
    await connection.close()
  }
}

try {
  await main()
} catch (error: unknown) {
  if (error instanceof ConfigError || error instanceof UnmappedContractingEntityError || error instanceof MissingContractingEntityError) {
    process.stderr.write(`${error.message}\n`)
    process.exit(1)
  }

  throw error
}
