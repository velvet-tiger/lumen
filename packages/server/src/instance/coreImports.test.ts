import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'
import { z } from 'zod'

/**
 * The packages never reach into an app: the instance is passed in (ADR-0032).
 * An app, its tests included, reaches the packages only by the entries their
 * `package.json` exports. The two packages do not import each other.
 *
 * A test and not oxlint's `no-restricted-imports`, which matches the text of
 * an import and not the file it names.
 */

/** Names the whole repository in its cases, so it is not held to its own rule. */
const THIS_FILE = fileURLToPath(import.meta.url)
const REPOSITORY = fileURLToPath(new URL('../../../../', import.meta.url))
const APPS = join(REPOSITORY, 'apps')
const LITERAD = join(APPS, 'literad')
const SERVER = join(REPOSITORY, 'packages/server')
const WEB = join(REPOSITORY, 'packages/web')
const SCOPE = '@velvet-tiger/'
const SCANNED = new Set(['.ts', '.tsx', '.css', '.html'])
const NOT_SOURCE = new Set(['node_modules', 'dist'])

const manifestSchema = z.object({ name: z.string(), exports: z.record(z.string(), z.object({ 'lumen-source': z.string(), types: z.string().optional(), default: z.string() })) })

interface PublicEntry {
  /** What an app writes, such as `@velvet-tiger/lumen-server/schema`. */
  readonly specifier: string
  readonly source: string
}

function publicEntries(folder: string): readonly PublicEntry[] {
  const manifest = manifestSchema.parse(JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')))

  return Object.entries(manifest.exports).map(([path, target]) => ({ specifier: manifest.name + path.slice(1), source: join(folder, target['lumen-source']) }))
}

const PUBLIC_ENTRIES = [SERVER, WEB].flatMap(publicEntries)
const PUBLIC_SPECIFIERS = new Set(PUBLIC_ENTRIES.map((entry) => entry.specifier))

/** Every quoted string: imports, `import()`, `vi.mock`, `new URL` and CSS `@import` or `@source` alike. */
const QUOTED = /(['"`])([^'"`\n]+)\1/gu

function quotedPaths(source: string): { readonly relative: readonly string[]; readonly scoped: readonly string[] } {
  const quoted = [...source.matchAll(QUOTED)].map((match) => match[2] ?? '')

  return { relative: quoted.filter((path) => /^\.\.?\//u.test(path)), scoped: quoted.filter((path) => path.startsWith(SCOPE)) }
}

function isInside(folder: string, target: string): boolean {
  return target === folder || target.startsWith(folder + sep)
}

function isTest(file: string): boolean {
  return /\.test\.tsx?$/u.test(file)
}

/** The paths in a package's file that name a file in an app. */
function reachesApp(file: string, source: string): readonly string[] {
  return quotedPaths(source).relative.filter((path) => isInside(APPS, resolve(dirname(file), path)))
}

/**
 * The paths in a package's file that leave the package, by path or by the
 * other package's name. A test may read the other package's source by path, to
 * check that the two sides agree.
 */
function leavesPackage(folder: string, file: string, source: string): readonly string[] {
  const { relative: paths, scoped } = quotedPaths(source)
  const other = join(folder === SERVER ? WEB : SERVER, 'src')
  const own = folder === SERVER ? `${SCOPE}lumen-server` : `${SCOPE}lumen-web`

  return [
    ...paths.filter((path) => {
      const target = resolve(dirname(file), path)

      return !isInside(folder, target) && !(isTest(file) && isInside(other, target))
    }),
    ...scoped.filter((name) => name !== own && !name.startsWith(`${own}/`)),
  ]
}

/** The paths in an app's file that name a package other than by a public entry. */
function reachesPastEntries(file: string, source: string): readonly string[] {
  const { relative: paths, scoped } = quotedPaths(source)

  return [...paths.filter((path) => !isInside(LITERAD, resolve(dirname(file), path))), ...scoped.filter((name) => !PUBLIC_SPECIFIERS.has(name))]
}

function filesIn(folder: string): readonly string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)

    if (entry.isDirectory()) {
      return NOT_SOURCE.has(entry.name) ? [] : filesIn(path)
    }

    return SCANNED.has(extname(entry.name)) ? [path] : []
  })
}

function offendersIn(files: readonly string[], offences: (file: string, source: string) => readonly string[]): readonly string[] {
  return files.flatMap((file) => offences(file, readFileSync(file, 'utf8')).map((path) => `${relative(REPOSITORY, file)}: ${path}`))
}

describe('core and the instance', () => {
  it('imports nothing from the instance in any core file', () => {
    const files = [SERVER, WEB].flatMap(filesIn)

    expect(files.length).toBeGreaterThan(100)
    expect(offendersIn(files, reachesApp)).toEqual([])
  })

  it.each([
    ['server', SERVER],
    ['web', WEB],
  ])('imports nothing from outside its own package in the %s package, but for parity tests', (_name, folder) => {
    const files = filesIn(folder).filter((file) => file !== THIS_FILE)

    expect(files.length).toBeGreaterThan(50)
    expect(offendersIn(files, (file, source) => leavesPackage(folder, file, source))).toEqual([])
  })

  it('imports only the public entries of core in any instance file, tests included', () => {
    const files = filesIn(LITERAD)

    expect(files.length).toBeGreaterThan(10)
    expect(offendersIn(files, reachesPastEntries)).toEqual([])
  })

  it('names only entries that exist', () => {
    expect([...PUBLIC_SPECIFIERS]).toEqual(['', '/schema', '/testing'].map((path) => `${SCOPE}lumen-server${path}`).concat(`${SCOPE}lumen-web`, `${SCOPE}lumen-web/styles.css`))
    expect(PUBLIC_ENTRIES.filter((entry) => !existsSync(entry.source))).toEqual([])
  })

  it('tells a public entry from the rest of core', () => {
    const file = join(LITERAD, 'src/server/db/migrations.test.ts')
    const up = '../../../../..'

    for (const entry of PUBLIC_SPECIFIERS) {
      expect(reachesPastEntries(file, `import { a } from '${entry}'`), entry).toEqual([])
    }

    for (const inside of ['lumen-server/src/db/migrations.ts', 'lumen-server/testing/database', 'lumen-web/brand', 'lumen-other']) {
      expect(reachesPastEntries(file, `vi.mock('${SCOPE}${inside}')`), inside).toHaveLength(1)
    }

    // By path, even a public entry is refused.
    expect(reachesPastEntries(file, `import { a } from '${up}/packages/server/src/index.ts'`)).toHaveLength(1)
    expect(reachesPastEntries(file, "import { instance } from '../instance.ts'")).toEqual([])
  })

  it('tells the instance from core’s own contract folder', () => {
    const up = '..'

    expect(reachesApp(join(SERVER, 'src/server.ts'), `import { a } from '${up}/${up}/${up}/apps/literad/src/server/instance.ts'`)).toHaveLength(1)
    expect(reachesApp(join(WEB, 'src/shell/x.tsx'), `await import("${up}/${up}/${up}/${up}/apps/literad/src/web/brand.ts")`)).toHaveLength(1)
    expect(reachesApp(join(SERVER, 'src/db/seed.ts'), `import { a } from '${up}/instance/settings.ts'`)).toEqual([])
  })

  it('tells a parity test from other code that reads the other package', () => {
    const up = '..'
    const webSource = `import { a } from '${up}/${up}/${up}/web/src/records/fieldControls.ts'`

    expect(leavesPackage(SERVER, join(SERVER, 'src/records/pageType.test.ts'), webSource)).toEqual([])
    expect(leavesPackage(SERVER, join(SERVER, 'src/records/pageType.ts'), webSource)).toHaveLength(1)
    expect(leavesPackage(SERVER, join(SERVER, 'src/testing/records.ts'), webSource)).toHaveLength(1)
    expect(leavesPackage(SERVER, join(SERVER, 'src/app.ts'), `import '${SCOPE}lumen-web'`)).toHaveLength(1)
    expect(leavesPackage(WEB, join(WEB, 'src/api/x.test.ts'), `import { a } from '${up}/${up}/${up}/server/src/index.ts'`)).toEqual([])
    expect(leavesPackage(WEB, join(WEB, 'src/api/x.ts'), `import { a } from '${up}/${up}/${up}/server/src/index.ts'`)).toHaveLength(1)
    expect(leavesPackage(WEB, join(WEB, 'src/api/x.test.ts'), `import { a } from '${up}/${up}/${up}/${up}/apps/literad/src/web/brand.ts'`)).toHaveLength(1)
    expect(leavesPackage(WEB, join(WEB, 'src/api/x.ts'), `import { a } from '${SCOPE}lumen-server'`)).toHaveLength(1)
  })
})
