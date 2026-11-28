import { ConfigError, parseDatabaseConfig } from '../config.ts'
import { connectDatabase } from '../db/connection.ts'
import { describeMakeAdminOutcome, makePlatformAdmin } from './makeAdmin.ts'

/**
 * Entry point for `npm run admin -- <email>` and `make admin EMAIL=<email>`.
 * Exits 0 when the account is a platform admin, including when it already
 * was, and 1 when there is no such account.
 */

const USAGE = 'Usage: npm run admin -- person@example.com   (or: make admin EMAIL=person@example.com)'

async function main(argv: readonly string[]): Promise<number> {
  const [email, ...extra] = argv

  if (email === undefined || email.length === 0 || extra.length > 0) {
    process.stderr.write(`${USAGE}\n`)
    return 1
  }

  const config = parseDatabaseConfig(process.env)
  const connection = connectDatabase(config.databaseUrl)

  try {
    const outcome = await makePlatformAdmin(connection.db, { email })
    const ok = outcome.kind !== 'no_account'
    const stream = ok ? process.stdout : process.stderr

    stream.write(`${describeMakeAdminOutcome(outcome)}\n`)
    return ok ? 0 : 1
  } finally {
    await connection.close()
  }
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error: unknown) {
  if (error instanceof ConfigError) {
    process.stderr.write(`${error.message}\n`)
    process.exit(1)
  }

  throw error
}
