import { ConfigError, parseDatabaseConfig } from '../config.ts'
import { connectDatabase } from '../db/connection.ts'
import { describeReinstateOutcome, reinstateAccess } from './revocation.ts'

/**
 * Entry point for `npm run reinstate -- <email>` and `make reinstate EMAIL=<email>`.
 * Clears a revocation. A platform admin's step, from the command line.
 * Exits 0 when the address is not revoked afterwards,
 * and 1 when it has no invitation.
 */

const USAGE = 'Usage: npm run reinstate -- person@example.com   (or: make reinstate EMAIL=person@example.com)'

async function main(argv: readonly string[]): Promise<number> {
  const [email, ...extra] = argv

  if (email === undefined || email.length === 0 || extra.length > 0) {
    process.stderr.write(`${USAGE}\n`)
    return 1
  }

  const config = parseDatabaseConfig(process.env)
  const connection = connectDatabase(config.databaseUrl)

  try {
    const outcome = await reinstateAccess(connection.db, { email, actor: { kind: 'operator' }, surface: 'cli' })
    const ok = outcome.kind !== 'not_invited'
    const stream = ok ? process.stdout : process.stderr

    stream.write(`${describeReinstateOutcome(outcome)}\n`)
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
