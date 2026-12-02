import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Core tests run against this neutral fixture instance, not the adopter's
 * instance in `src/instance/server/` (ADR-0020 step 5, VEL-588). Vitest's
 * `server` project and the child processes some tests spawn both send their
 * imports of the instance's three contract files through this one resolver.
 */

const FIXTURE_DIRECTORY = dirname(fileURLToPath(import.meta.url))
const INSTANCE_DIRECTORY = resolve(FIXTURE_DIRECTORY, '../../../instance/server')

/** The instance files a fixture replaces. `instance.ts` gathers them, so it sees the fixture too. */
const REDIRECTED_FILES: ReadonlyMap<string, string> = new Map(
  ['settings.ts', 'recordTypes.ts', 'sections.ts'].map((file) => [join(INSTANCE_DIRECTORY, file), join(FIXTURE_DIRECTORY, file)]),
)

/**
 * Returns the fixture file to load in place of `target`, or `undefined` to
 * load `target` itself. Both paths are absolute file paths. The fixture files
 * import the real parsers from the instance files they replace, so an import
 * from inside this folder is never redirected.
 */
export function fixtureInstancePath(target: string, importer: string | undefined): string | undefined {
  if (importer !== undefined && importer.startsWith(FIXTURE_DIRECTORY + sep)) {
    return undefined
  }

  return REDIRECTED_FILES.get(target)
}
