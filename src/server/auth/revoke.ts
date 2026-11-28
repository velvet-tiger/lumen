import { ConfigError, parseInvitationConfig } from '../config.ts'
import { connectDatabase } from '../db/connection.ts'
import { describeRevokeOutcome, revokeAccess } from './revocation.ts'

/**
 * Entry point for `npm run revoke -- <email>` and `make revoke EMAIL=<email>`.
 * Marks an address revoked and ends its sessions.
 * Exits 0 when it is revoked afterwards, including when it already was,
 * and 1 when it has no invitation or is the last platform admin who can sign in.
 */

const USAGE = 'Usage: npm run revoke -- person@example.com   (or: make revoke EMAIL=person@example.com)'

async function main(argv: readonly string[]): Promise<number> {
  const [email, ...extra] = argv

  if (email === undefined || email.length === 0 || extra.length > 0) {
    process.stderr.write(`${USAGE}\n`)
    return 1
  }

  // AUTH_ALLOWED_DOMAINS too: revoking refuses to leave no admin who can sign in.
  const config = parseInvitationConfig(process.env)
  const connection = connectDatabase(config.databaseUrl)

  try {
    const outcome = await revokeAccess(connection.db, {
      email,
      now: new Date(),
      allowedDomains: config.allowedDomains,
      actor: { kind: 'operator' },
      surface: 'cli',
    })
    const ok = outcome.kind === 'revoked' || outcome.kind === 'already_revoked'
    const stream = ok ? process.stdout : process.stderr

    stream.write(`${describeRevokeOutcome(outcome)}\n`)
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
