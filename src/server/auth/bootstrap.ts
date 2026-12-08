import { ConfigError, parseInvitationConfig } from '../config.ts'
import { connectDatabase } from '../db/connection.ts'
import { bootstrapPlatformAdmin, describeBootstrapOutcome } from './bootstrapAdmin.ts'

/**
 * Entry point for `npm run bootstrap -- <email>` and `make bootstrap EMAIL=<email>`.
 * Invites the address and makes it a platform admin, at once or at its first
 * sign-in (VEL-652). Exits 0 when the address is or will be an admin, and 1
 * when it is refused.
 */

const USAGE = 'Usage: npm run bootstrap -- person@example.com   (or: make bootstrap EMAIL=person@example.com)'

const SUCCEEDED = new Set(['granted', 'already_admin', 'pending', 'already_pending'])

async function main(argv: readonly string[]): Promise<number> {
  const [email, ...extra] = argv

  if (email === undefined || email.length === 0 || extra.length > 0) {
    process.stderr.write(`${USAGE}\n`)
    return 1
  }

  const config = parseInvitationConfig(process.env)
  const connection = connectDatabase(config.databaseUrl)

  try {
    const outcome = await bootstrapPlatformAdmin(connection.db, { email, allowedDomains: config.allowedDomains })
    const ok = SUCCEEDED.has(outcome.kind)
    const stream = ok ? process.stdout : process.stderr

    stream.write(`${describeBootstrapOutcome(outcome)}\n`)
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
