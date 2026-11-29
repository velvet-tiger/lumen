import { ConfigError, parseDatabaseConfig } from '../config.ts'
import { connectDatabase } from './connection.ts'
import { describeTagSeedOutcomes, seedTags } from './seedTags.ts'
import { describeSeedOutcomes, seedWorkspaces } from './seedWorkspaces.ts'

/** Entry point for `npm run seed` and `make seed`. Creates the three starting workspaces, then their starter tags, if missing. */
async function main(): Promise<void> {
  const config = parseDatabaseConfig(process.env)
  const connection = connectDatabase(config.databaseUrl)

  try {
    process.stdout.write(`${describeSeedOutcomes(await seedWorkspaces(connection.db))}\n`)
    process.stdout.write(`${describeTagSeedOutcomes(await seedTags(connection.db))}\n`)
  } finally {
    await connection.close()
  }
}

try {
  await main()
} catch (error: unknown) {
  if (error instanceof ConfigError) {
    process.stderr.write(`${error.message}\n`)
    process.exit(1)
  }

  throw error
}
