import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * Core never reaches into an instance: the instance is passed in (ADR-0032).
 * An instance, its tests included, reaches core only through the public entries.
 *
 * A test and not oxlint's `no-restricted-imports`, which matches the text of
 * an import and not the file it names. `../instance/settings.ts` is core's own
 * contract from `src/server/db/` and would be the instance from `src/server/`.
 */

const SOURCE = fileURLToPath(new URL('../../', import.meta.url))
const INSTANCE = join(SOURCE, 'instance')
const CORE = ['server', 'web'].map((folder) => join(SOURCE, folder))
/** The files an instance may import from core. The packages will export these and nothing else. */
const PUBLIC_ENTRIES = new Set(['server/index.ts', 'server/schema.ts', 'server/testing/index.ts', 'web/index.ts'].map((entry) => join(SOURCE, entry)))
const SCANNED = new Set(['.ts', '.tsx', '.css', '.html'])

/** Every quoted relative path: imports, `import()`, `vi.mock`, `new URL` and CSS `@import` or `@source` alike. */
const RELATIVE_PATH = /(['"`])(\.\.?\/[^'"`\n]*)\1/gu

function relativePaths(source: string): readonly string[] {
  return [...source.matchAll(RELATIVE_PATH)].map((match) => match[2] ?? '')
}

function isInside(folder: string, target: string): boolean {
  return target === folder || target.startsWith(folder + sep)
}

function reachesInstance(file: string, source: string): readonly string[] {
  return relativePaths(source).filter((path) => isInside(INSTANCE, resolve(dirname(file), path)))
}

/** The paths in an instance's file that name a core file other than a public entry. */
function reachesPastEntries(file: string, source: string): readonly string[] {
  return relativePaths(source).filter((path) => {
    const target = resolve(dirname(file), path)

    return CORE.some((folder) => isInside(folder, target)) && !PUBLIC_ENTRIES.has(target)
  })
}

function filesIn(folders: readonly string[]): readonly string[] {
  return folders.flatMap((folder) =>
    readdirSync(folder, { recursive: true, encoding: 'utf8' })
      .filter((path) => SCANNED.has(extname(path)))
      .map((path) => join(folder, path)),
  )
}

describe('core and the instance', () => {
  it('imports nothing from the instance in any core file', () => {
    const files = filesIn(CORE)
    const offenders = files.flatMap((file) => reachesInstance(file, readFileSync(file, 'utf8')).map((path) => `${relative(SOURCE, file)}: ${path}`))

    expect(files.length).toBeGreaterThan(100)
    expect(offenders).toEqual([])
  })

  it('imports only the public entries of core in any instance file, tests included', () => {
    const files = filesIn([INSTANCE])
    const offenders = files.flatMap((file) => reachesPastEntries(file, readFileSync(file, 'utf8')).map((path) => `${relative(SOURCE, file)}: ${path}`))

    expect(files.length).toBeGreaterThan(10)
    expect(offenders).toEqual([])
  })

  it('names only entries that exist', () => {
    expect([...PUBLIC_ENTRIES].filter((entry) => !existsSync(entry))).toEqual([])
  })

  it('tells a public entry from the rest of core', () => {
    const file = join(INSTANCE, 'server/db/migrations.test.ts')
    const up = '../../..'

    for (const entry of ['server/index.ts', 'server/schema.ts', 'server/testing/index.ts', 'web/index.ts']) {
      expect(reachesPastEntries(file, `import { a } from '${up}/${entry}'`), entry).toEqual([])
    }

    for (const inside of ['server/db/migrations.ts', 'server/db/schema/index.ts', 'server/testing/database.ts', 'web/brand/brand.ts']) {
      expect(reachesPastEntries(file, `vi.mock('${up}/${inside}')`), inside).toHaveLength(1)
    }

    expect(reachesPastEntries(file, "import { instance } from '../instance.ts'")).toEqual([])
  })

  it('tells the instance from core’s own contract folder', () => {
    const up = '..'

    expect(reachesInstance(join(SOURCE, 'server/server.ts'), `import { a } from '${up}/instance/server/instance.ts'`)).toHaveLength(1)
    expect(reachesInstance(join(SOURCE, 'web/shell/x.tsx'), `await import("${up}/${up}/instance/web/brand.ts")`)).toHaveLength(1)
    expect(reachesInstance(join(SOURCE, 'server/db/seed.ts'), `import { a } from '${up}/instance/settings.ts'`)).toEqual([])
  })
})
