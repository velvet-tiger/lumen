import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseSync } from 'vite'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

/**
 * The packages never reach into an app: the instance is passed in (ADR-0032).
 * An app, its tests included, reaches the packages only by the entries their
 * `package.json` exports. The two packages do not import each other. Each
 * workspace declares every package it imports, which npm's hoisting would
 * otherwise hide until it ran outside this repository.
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
const SCANNED = new Set(['.ts', '.tsx', '.js', '.css', '.html'])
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

const nameSchema = z.object({ name: z.string() })

/** The apps' own names. npm links each one into `node_modules`, so an import by name would resolve. */
const APP_NAMES = readdirSync(APPS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => nameSchema.parse(JSON.parse(readFileSync(join(APPS, entry.name, 'package.json'), 'utf8'))).name)

/**
 * Whatever follows an opening quote, or the bracket of a CSS `url(`: imports,
 * `import()`, `vi.mock`, `new URL`, CSS `@import` and `@source` alike. It does
 * not pair quotes, because an apostrophe earlier on the line would then hide a
 * path. A path starts at every quote, so each one is looked at.
 */
const QUOTED = /(?:['"`]|url\(\s*)(?=([^'"`)\s]+))/gu

interface QuotedPaths {
  readonly relative: readonly string[]
  readonly scoped: readonly string[]
  readonly apps: readonly string[]
}

function quotedPaths(source: string): QuotedPaths {
  const quoted = [...source.matchAll(QUOTED)].map((match) => match[1] ?? '')

  return {
    relative: quoted.filter((path) => /^\.\.?\//u.test(path)),
    scoped: quoted.filter((path) => path.startsWith(SCOPE)),
    apps: quoted.filter((path) => APP_NAMES.some((name) => path.startsWith(`${name}/`))),
  }
}

/** Through `node_modules` a path can reach any file of a package while it looks like it stays inside the workspace. */
function goesThroughNodeModules(path: string): boolean {
  return path.split('/').includes('node_modules')
}

function isInside(folder: string, target: string): boolean {
  return target === folder || target.startsWith(folder + sep)
}

function isTest(file: string): boolean {
  return /\.test\.tsx?$/u.test(file)
}

/**
 * The paths in a package's file that name a file in an app, by path or by the
 * app's name. The name alone counts only where it is imported, because
 * `literad` is also a value in test data.
 */
function reachesApp(file: string, source: string): readonly string[] {
  const { relative: paths, apps } = quotedPaths(source)

  const byName = importedModules(file, source).filter((specifier) => APP_NAMES.includes(specifier))

  return [...paths.filter((path) => isInside(APPS, resolve(dirname(file), path))), ...apps, ...byName]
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

      return goesThroughNodeModules(path) || (!isInside(folder, target) && !(isTest(file) && isInside(other, target)))
    }),
    ...scoped.filter((name) => name !== own && !name.startsWith(`${own}/`)),
  ]
}

/** The paths in an app's file that name a package other than by a public entry. */
function reachesPastEntries(file: string, source: string): readonly string[] {
  const { relative: paths, scoped } = quotedPaths(source)

  return [...paths.filter((path) => goesThroughNodeModules(path) || !isInside(LITERAD, resolve(dirname(file), path))), ...scoped.filter((name) => !PUBLIC_SPECIFIERS.has(name))]
}

const dependenciesSchema = z.record(z.string(), z.string()).default({})
const workspaceSchema = z.object({ name: z.string(), dependencies: dependenciesSchema, peerDependencies: dependenciesSchema, devDependencies: dependenciesSchema })

interface Workspace {
  readonly folder: string
  readonly name: string
  /** What a consumer's install brings: `dependencies` and `peerDependencies`. */
  readonly installed: ReadonlySet<string>
  readonly development: ReadonlySet<string>
}

function readWorkspace(folder: string): Workspace {
  const manifest = workspaceSchema.parse(JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')))

  return {
    folder,
    name: manifest.name,
    installed: new Set([...Object.keys(manifest.dependencies), ...Object.keys(manifest.peerDependencies)]),
    development: new Set(Object.keys(manifest.devDependencies)),
  }
}

const ROOT_WORKSPACE = readWorkspace(REPOSITORY)

/** What a file imports, as the parser reads it, so text inside a comment or a string is not mistaken for an import. */
function importedModules(file: string, source: string): readonly string[] {
  if (file.endsWith('.css')) {
    return [...source.matchAll(/@import\s+(?:url\(\s*)?['"]?([^'")\s;]+)/gu)].map((match) => match[1] ?? '')
  }

  if (!/\.[jt]sx?$/u.test(file)) {
    return []
  }

  const { module, errors } = parseSync(file, source)

  if (errors.length > 0) {
    throw new Error(`Could not parse ${file}: ${errors.map((error) => error.message).join(', ')}`)
  }

  return [
    ...module.staticImports.map((entry) => entry.moduleRequest.value),
    ...module.staticExports.flatMap((statement) => statement.entries.flatMap((entry) => (entry.moduleRequest === null ? [] : [entry.moduleRequest.value]))),
    ...module.dynamicImports.flatMap((entry) => /^(['"`])([^'"`$]+)\1$/u.exec(source.slice(entry.moduleRequest.start, entry.moduleRequest.end))?.[2] ?? []),
  ]
}

/** `better-auth/api` is in the package `better-auth`, and `@scope/name/path` in `@scope/name`. */
function packageOf(specifier: string): string {
  return specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/')
}

/**
 * The packages a file imports that its workspace does not declare. Code in
 * `src/` ships, so a development dependency is not enough for it. A test or a
 * test helper may also use the root's development dependencies.
 */
function undeclaredImports(workspace: Workspace, file: string, source: string): readonly string[] {
  const path = relative(workspace.folder, file).split(sep)
  const forTests = isTest(file) || (path[0] === 'src' && path[1] === 'testing')
  const ships = path[0] === 'src' && !forTests

  return importedModules(file, source).filter((specifier) => {
    if (/^[./#]/u.test(specifier) || isBuiltin(specifier)) {
      return false
    }

    const name = packageOf(specifier)

    return !(name === workspace.name || workspace.installed.has(name) || (!ships && workspace.development.has(name)) || (forTests && ROOT_WORKSPACE.development.has(name)))
  })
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
    const files = [SERVER, WEB].flatMap(filesIn).filter((file) => file !== THIS_FILE)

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

  it.each([
    ['server', SERVER],
    ['web', WEB],
    ['literad', LITERAD],
  ])('declares every package it imports in the package.json of %s', (_name, folder) => {
    const workspace = readWorkspace(folder)

    expect(offendersIn(filesIn(folder), (file, source) => undeclaredImports(workspace, file, source))).toEqual([])
  })

  it('declares every package the scripts at the repository root import', () => {
    const files = readdirSync(REPOSITORY).filter((name) => SCANNED.has(extname(name))).map((name) => join(REPOSITORY, name))

    expect(files.length).toBeGreaterThan(1)
    expect(offendersIn(files, (file, source) => undeclaredImports(ROOT_WORKSPACE, file, source))).toEqual([])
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

  it('refuses an app by its package name', () => {
    const file = join(SERVER, 'src/app.ts')

    expect(APP_NAMES).toContain('literad')
    expect(reachesApp(file, "import x from 'literad/src/server/instance.ts'")).toHaveLength(1)
    expect(reachesApp(file, "await import('literad')")).toHaveLength(1)
    expect(reachesApp(file, "import x from 'literadical'; const entity = 'literad'")).toEqual([])
  })

  it('finds an import after an apostrophe on the same line', () => {
    const up = '..'

    expect(leavesPackage(SERVER, join(SERVER, 'src/app.ts'), `/* core's */ import x from '${up}/${up}/web/src/index.ts'`)).toHaveLength(1)
    expect(reachesPastEntries(join(LITERAD, 'src/server/server.ts'), `/* core's */ import x from '${SCOPE}lumen-server/src/app.ts'`)).toHaveLength(1)
  })

  it('refuses a path through node_modules', () => {
    const inside = `node_modules/${SCOPE}lumen-server/src/app.ts`

    expect(reachesPastEntries(join(LITERAD, 'src/server/server.ts'), `import x from '../../${inside}'`)).toHaveLength(1)
    expect(leavesPackage(WEB, join(WEB, 'src/index.ts'), `import x from '../${inside}'`)).toHaveLength(1)
  })

  it('scans JavaScript files and unquoted CSS addresses', () => {
    const up = '..'
    const css = `@import url(${up}/${up}/server/src/x.css);`

    expect(filesIn(WEB)).toContain(join(WEB, 'src/design/data.js'))
    expect(filesIn(SERVER)).toContain(join(SERVER, 'bin/lumen.js'))
    expect(leavesPackage(WEB, join(WEB, 'src/styles.css'), css)).toHaveLength(1)
    expect(leavesPackage(WEB, join(WEB, 'src/styles.css'), 'src: url(./fonts/a.ttf)')).toEqual([])
  })

  it('tells a declared package from one that hoisting lets through', () => {
    const app = readWorkspace(LITERAD)
    const server = readWorkspace(SERVER)
    const web = readWorkspace(WEB)
    const undeclared = "import { z } from 'zod'"

    expect(undeclaredImports(app, join(LITERAD, 'src/server/settings.ts'), undeclared)).toEqual(['zod'])
    expect(undeclaredImports(app, join(LITERAD, 'src/server/settings.ts'), "export * from 'zod/mini'; await import('hono')")).toEqual(['zod/mini', 'hono'])
    expect(undeclaredImports(web, join(WEB, 'src/other.css'), '@import "missing/a.css"; @import "tailwindcss";')).toEqual(['missing/a.css'])
    expect(undeclaredImports(server, join(SERVER, 'src/app.ts'), `${undeclared}; import 'node:fs'; import './config.ts'; import '#cli'; import '${SCOPE}lumen-server'`)).toEqual([])
    expect(undeclaredImports(server, join(SERVER, 'src/app.ts'), "// import a from 'missing'")).toEqual([])

    // `vitest` is a development dependency, and `jsdom` is only the root's.
    const testing = "import 'vitest'; import 'jsdom'"
    expect(undeclaredImports(server, join(SERVER, 'src/app.ts'), testing)).toEqual(['vitest', 'jsdom'])
    expect(undeclaredImports(server, join(SERVER, 'src/app.test.ts'), testing)).toEqual([])
    expect(undeclaredImports(server, join(SERVER, 'drizzle.config.ts'), testing)).toEqual(['jsdom'])
  })
})
