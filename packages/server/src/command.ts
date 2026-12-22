import type { CheckedServerInstance } from './instance/serverInstance.ts'

export type CommandInput = {
  readonly instance: CheckedServerInstance
  /** The arguments after the command's name. */
  readonly argv: readonly string[]
  /** The absolute path of the instance's Drizzle schema, or null when the caller names none. */
  readonly schemaPath: string | null
}

/** One of the commands `runLumenCommand` runs. Answers with the exit code. */
export type LumenCommand = (input: CommandInput) => Promise<number>
