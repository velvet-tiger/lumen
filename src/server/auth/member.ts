import { z } from 'zod'

import { ConfigError, parseMemberToolConfig } from '../config.ts'
import { connectDatabase } from '../db/connection.ts'
import { createLogger, stdoutSink } from '../logger.ts'
import { createWorkspaceService, describeGrantRoleOutcome } from '../services/workspaces.ts'
import { workspaceRoleSchema } from '../workspaceRole.ts'
import { createAuth } from './createAuth.ts'
import { createInvitationLookup } from './invitations.ts'

/**
 * Entry point for `npm run member -- <email> <workspace> <role>` and
 * `make member EMAIL=... WORKSPACE=... ROLE=...`, the command-line form of
 * setting a role on the admin screens. Adds an existing account to a workspace through the
 * organization plugin, or changes an existing role with --change-role.
 * Exits 0 when the account has that role afterwards, including when it
 * already had, and 1 otherwise.
 */

const USAGE =
  'Usage: npm run member -- person@example.com my-workspace owner [--change-role]   (or: make member EMAIL=person@example.com WORKSPACE=my-workspace ROLE=owner [CHANGE=yes])'

/**
 * Without --change-role an existing different role is left alone, so a typo
 * cannot quietly demote someone. With it, the role changes, and the owner
 * trigger still refuses to leave a workspace without an owner. This is the
 * recovery path when no owner is left to use the API.
 */
const CHANGE_ROLE_FLAG = '--change-role'

const argumentsSchema = z.union([
  z.tuple([z.string().min(1), z.string().min(1), workspaceRoleSchema]),
  z.tuple([z.string().min(1), z.string().min(1), workspaceRoleSchema, z.literal(CHANGE_ROLE_FLAG)]),
])

async function main(argv: readonly string[]): Promise<number> {
  const parsed = argumentsSchema.safeParse(argv)

  if (!parsed.success) {
    process.stderr.write(`${USAGE}\nROLE is one of: ${workspaceRoleSchema.options.join(', ')}.\n`)
    return 1
  }

  const [email, workspaceSlug, role] = parsed.data
  const changeRole = parsed.data.length === 4
  const config = parseMemberToolConfig(process.env)
  const logger = createLogger(config.logLevel, stdoutSink)
  const connection = connectDatabase(config.databaseUrl)
  const now = () => new Date()

  try {
    const auth = createAuth({ config: config.auth, db: connection.db, logger, invitations: createInvitationLookup(connection.db), now })
    const service = createWorkspaceService({
      db: connection.db,
      changes: auth.workspaces,
      logger,
      allowedDomains: config.auth.allowedDomains,
      now,
    })
    const outcome = await service.grantRole({ email, workspaceSlug, role, changeRole })
    const ok = outcome.kind === 'added' || outcome.kind === 'unchanged' || outcome.kind === 'changed'
    const stream = ok ? process.stdout : process.stderr

    stream.write(`${describeGrantRoleOutcome(outcome)}\n`)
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
