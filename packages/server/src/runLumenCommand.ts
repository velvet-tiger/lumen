import { adminCommand } from './auth/admin.ts'
import { bootstrapCommand } from './auth/bootstrap.ts'
import { inviteCommand } from './auth/invite.ts'
import { memberCommand } from './auth/member.ts'
import { reinstateCommand } from './auth/reinstate.ts'
import { revokeCommand } from './auth/revoke.ts'
import type { LumenCommand } from './command.ts'
import { generateInstanceMigrationCommand } from './db/generateInstanceMigration.ts'
import { migrateCommand } from './db/migrate.ts'
import { seedCommand } from './db/seed.ts'
import { exitOnExpectedError } from './expectedErrors.ts'
import { InvalidInstanceError } from './instance/invalidInstance.ts'
import { checkServerInstance } from './instance/serverInstance.ts'
import type { CheckedServerInstance, ServerInstance } from './instance/serverInstance.ts'

/** The one command that may find no migrations folder, because it writes it. */
const GENERATE_COMMAND = 'db-generate-instance'

const COMMANDS: ReadonlyMap<string, LumenCommand> = new Map([
  ['migrate', migrateCommand],
  ['seed', seedCommand],
  ['invite', inviteCommand],
  ['admin', adminCommand],
  ['bootstrap', bootstrapCommand],
  ['member', memberCommand],
  ['revoke', revokeCommand],
  ['reinstate', reinstateCommand],
  [GENERATE_COMMAND, generateInstanceMigrationCommand],
])

export type LumenCommandOptions = {
  readonly instance: ServerInstance
  /** The command's name, then its arguments: `process.argv.slice(2)` in a consumer's entry file. */
  readonly argv: readonly string[]
  /** The absolute path of the instance's Drizzle schema. Only `db-generate-instance` needs it. */
  readonly schemaPath?: string | null
}

/** A schema whose migrations have nowhere to go would never reach a database, so every command refuses it. */
function refuseSchemaWithoutFolder({ migrationsFolder }: CheckedServerInstance, schemaPath: string | null): void {
  if (schemaPath !== null && migrationsFolder === null) {
    throw new InvalidInstanceError(
      `lumen.schema names a Drizzle schema, ${schemaPath}, but the instance has no migrationsFolder. Set migrationsFolder in the instance, or remove lumen.schema from package.json.`,
    )
  }
}

/**
 * Runs one Lumen command for an instance and sets the process's exit code.
 * Checks the instance first, whichever command it is.
 */
export async function runLumenCommand({ instance, argv, schemaPath = null }: LumenCommandOptions): Promise<void> {
  await exitOnExpectedError(async () => {
    const [name = '', ...rest] = argv
    const checked = checkServerInstance(instance, { allowNewMigrationsFolder: name === GENERATE_COMMAND })
    refuseSchemaWithoutFolder(checked, schemaPath)
    const command = COMMANDS.get(name)

    if (command === undefined) {
      process.stderr.write(`${name === '' ? 'No command given.' : `Unknown command "${name}".`} Commands: ${[...COMMANDS.keys()].join(', ')}.\n`)
      process.exitCode = 1
      return
    }

    process.exitCode = await command({ instance: checked, argv: rest, schemaPath })
  })
}
