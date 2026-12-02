import { fileURLToPath } from 'node:url'

/**
 * Node arguments that make a spawned command read the fixture instance. Put
 * them before the script path: `spawn(process.execPath, [...FIXTURE_INSTANCE_NODE_ARGUMENTS, script])`.
 */
export const FIXTURE_INSTANCE_NODE_ARGUMENTS: readonly string[] = ['--import', fileURLToPath(new URL('./register.ts', import.meta.url))]
