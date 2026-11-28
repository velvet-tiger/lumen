import { ConfigError, parseInvitationConfig } from '../config.ts'
import { connectDatabase } from '../db/connection.ts'
import { describeInviteOutcome, inviteAddress } from './inviteAddress.ts'

/**
 * Entry point for `npm run invite -- <email>` and `make invite EMAIL=<email>`.
 * Exits 0 when the address is invited, including when it already was, and 1
 * when it is refused.
 */

const USAGE = 'Usage: npm run invite -- person@example.com   (or: make invite EMAIL=person@example.com)'

async function main(argv: readonly string[]): Promise<number> {
  const [email, ...extra] = argv

  if (email === undefined || email.length === 0 || extra.length > 0) {
    process.stderr.write(`${USAGE}\n`)
    return 1
  }

  const config = parseInvitationConfig(process.env)
  const connection = connectDatabase(config.databaseUrl)

  try {
    const outcome = await inviteAddress(connection.db, {
      email,
      allowedDomains: config.allowedDomains,
      // The command line has no account.
      actor: { kind: 'operator' },
      surface: 'cli',
    })
    const ok = outcome.kind === 'invited' || outcome.kind === 'already_invited'
    const stream = ok ? process.stdout : process.stderr

    stream.write(`${describeInviteOutcome(outcome)}\n`)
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
