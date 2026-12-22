import { adminCommand } from './auth/admin.ts'
import { bootstrapCommand } from './auth/bootstrap.ts'
import { inviteCommand } from './auth/invite.ts'
import { memberCommand } from './auth/member.ts'
import { reinstateCommand } from './auth/reinstate.ts'
import { revokeCommand } from './auth/revoke.ts'
import type { LumenCommand } from './command.ts'
import { migrateCommand } from './db/migrate.ts'
import { seedCommand } from './db/seed.ts'
import { exitOnExpectedError } from './expectedErrors.ts'
import { checkServerInstance } from './instance/serverInstance.ts'
import type { ServerInstance } from './instance/serverInstance.ts'

const COMMANDS: ReadonlyMap<string, LumenCommand> = new Map([
  ['migrate', migrateCommand],
  ['seed', seedCommand],
  ['invite', inviteCommand],
  ['admin', adminCommand],
  ['bootstrap', bootstrapCommand],
  ['member', memberCommand],
  ['revoke', revokeCommand],
  ['reinstate', reinstateCommand],
])

export type LumenCommandOptions = {
  readonly instance: ServerInstance
  /** The command's name, then its arguments: `process.argv.slice(2)` in a consumer's entry file. */
  readonly argv: readonly string[]
}

/**
 * Runs one Lumen command for an instance and sets the process's exit code.
 * Checks the instance first, whichever command it is.
 */
export async function runLumenCommand({ instance, argv }: LumenCommandOptions): Promise<void> {
  await exitOnExpectedError(async () => {
    const checked = checkServerInstance(instance)
    const [name = '', ...rest] = argv
    const command = COMMANDS.get(name)

    if (command === undefined) {
      process.stderr.write(`${name === '' ? 'No command given.' : `Unknown command "${name}".`} Commands: ${[...COMMANDS.keys()].join(', ')}.\n`)
      process.exitCode = 1
      return
    }

    process.exitCode = await command({ instance: checked, argv: rest })
  })
}
