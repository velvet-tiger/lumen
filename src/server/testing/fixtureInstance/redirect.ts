import { realpathSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Core tests run against this neutral fixture instance, not the adopter's
 * instance in `src/instance/server/` (ADR-0020 step 5, VEL-588). Vitest's
 * `server` project and the child processes some tests spawn both send their
 * imports of the instance's three contract files through this one resolver.
 *
 * The fixture files import only core modules, never the adopter's files, so a
 * broken or unusual adopter instance cannot break the core suite.
 */

/**
 * A path in one comparable form: symbolic links resolved, as Vite resolves
 * them, and forward slashes, as Vite writes ids on every platform. A path that
 * does not exist is compared as given.
 */
export function comparablePath(path: string): string {
  // A Vite virtual id (`\0...`) or any other id that is not an absolute file path is never an instance file.
  if (path.includes('\0') || !isAbsolute(path)) {
    return path
  }

  let real: string

  try {
    real = realpathSync.native(path)
  } catch (error) {
    // A path that does not exist, or that runs through a file, cannot be one of the instance files, so it is compared as written.
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      real = path
    } else {
      throw error
    }
  }

  return real.replaceAll('\\', '/')
}

const FIXTURE_DIRECTORY = dirname(fileURLToPath(import.meta.url))
const INSTANCE_DIRECTORY = resolve(FIXTURE_DIRECTORY, '../../../instance/server')

/** The instance files a fixture replaces. `instance.ts` gathers them, so it sees the fixture too. */
const REDIRECTED_FILES: ReadonlyMap<string, string> = new Map(
  ['settings.ts', 'recordTypes.ts', 'sections.ts'].map((file) => [comparablePath(resolve(INSTANCE_DIRECTORY, file)), resolve(FIXTURE_DIRECTORY, file)]),
)

/**
 * Returns the fixture file to load in place of `target`, an absolute file
 * path, or `undefined` to load `target` itself.
 */
export function fixtureInstancePath(target: string): string | undefined {
  return REDIRECTED_FILES.get(comparablePath(target))
}
