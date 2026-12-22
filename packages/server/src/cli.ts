import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { ConsumerConfigError, readConsumerConfig } from './instance/consumerConfig.ts'
import type { ConsumerConfig } from './instance/consumerConfig.ts'
import type { ServerInstance } from './instance/serverInstance.ts'

export type CliOptions = {
  /** Where the command was started. The app is the nearest package.json at or above it. */
  readonly folder: string
  /** The command's name, then its arguments. */
  readonly argv: readonly string[]
}

/** First wins: `loadEnvFile` keeps a value that is already set, so the environment beats both files. */
const ENVIRONMENT_FILES = ['.env.local', '.env'] as const

function loadEnvironmentFiles(folder: string): void {
  for (const path of ENVIRONMENT_FILES.map((name) => join(folder, name)).filter((file) => existsSync(file))) {
    process.loadEnvFile(path)
  }
}

/** Loads the module the config names. Its value is typed but unchecked: `runLumenCommand` checks it before any command. */
async function loadInstance({ instancePath }: ConsumerConfig): Promise<ServerInstance> {
  const loaded: { readonly instance?: ServerInstance } = await import(pathToFileURL(instancePath).href)

  if (loaded.instance === undefined) {
    throw new ConsumerConfigError(`${instancePath}, which lumen.instance in package.json names, does not export \`instance\`.`)
  }

  return loaded.instance
}

/**
 * The `lumen` command. Reads the app's config, loads its `.env` files, loads
 * its instance, and runs the command as `runLumenCommand` does for any caller.
 */
export async function runCli({ folder, argv }: CliOptions): Promise<void> {
  try {
    const config = readConsumerConfig(folder)
    loadEnvironmentFiles(config.folder)
    const instance = await loadInstance(config)
    // Loaded here and not above, so nothing in core runs before the `.env` files are read.
    const { runLumenCommand } = await import('./runLumenCommand.ts')

    await runLumenCommand({ instance, argv, schemaPath: config.schemaPath })
  } catch (error: unknown) {
    if (!(error instanceof ConsumerConfigError)) {
      throw error
    }

    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  }
}
