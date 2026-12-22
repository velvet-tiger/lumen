import { BetterAuthInstallError } from './auth/betterAuthInstall.ts'
import { ConfigError } from './config.ts'
import { MissingContractingEntityError, UnmappedContractingEntityError } from './db/convertContractingEntities.ts'
import { SkippedMigrationsError } from './db/migrations.ts'
import { InvalidInstanceError } from './instance/invalidInstance.ts'
import { JobQueueStartError } from './jobs/queue.ts'
import { WebBundleError } from './webBundle.ts'

/** Problems the person running Lumen can fix. Their messages say how, so a stack would only hide them. */
const EXPECTED_ERRORS = [
  BetterAuthInstallError,
  ConfigError,
  InvalidInstanceError,
  JobQueueStartError,
  MissingContractingEntityError,
  SkippedMigrationsError,
  UnmappedContractingEntityError,
  WebBundleError,
] as const

/**
 * Runs an entry point. An expected error prints its message and exits 1. Any
 * other error is a bug, so it is thrown on and Node prints its stack.
 */
export async function exitOnExpectedError(run: () => Promise<void>): Promise<void> {
  try {
    await run()
  } catch (error: unknown) {
    if (error instanceof Error && EXPECTED_ERRORS.some((expected) => error instanceof expected)) {
      process.stderr.write(`${error.message}\n`)
      process.exit(1)
    }

    throw error
  }
}
