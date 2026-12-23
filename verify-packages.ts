import { execFileSync, spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

import { readUpstreamVersion, UPSTREAM_NAME } from './packages/better-auth-oauth-provider/upstream.ts'
import { createApiKeyService } from './packages/server/src/services/apiKeys.ts'
import { importedPackages } from './packages/server/src/testing/importedModules.ts'
import { createScratchDatabase } from './packages/server/src/testing/scratchDatabase.ts'
import type { ScratchDatabase } from './packages/server/src/testing/scratchDatabase.ts'
import {
  APP_ONLY_CLASS,
  APP_THEME_CLASS,
  check,
  componentSubstitutions,
  environmentFile,
  extensionSubstitutions,
  providerSubstitutions,
  EXTRA_FILES,
  portSubstitution,
  readmeFiles,
  readmeInstalls,
  readmeNodeArguments,
  splitReadme,
  splitWebReadme,
  substitute,
  tableSubstitutions,
  VEHICLE_SUBSTITUTIONS,
  VerifyError,
  withInstalls,
} from './verify-packages-app.ts'
import type { AppFiles, Installs } from './verify-packages-app.ts'

/**
 * Proves the packages work once installed, outside this repository.
 *
 * Inside it they always work, and that proves nothing: npm links each package
 * to its folder, and everything here asks for the source and not `dist/`.
 *
 * It builds and packs both packages and the OAuth provider fork, checks what is
 * in them, and installs them into a new app in a temporary folder. The app's files and its dependencies
 * come from the packed READMEs. It follows them twice over: first an app with
 * no tables, up to the sign-in screen, then the same app with a table, a
 * route, a tool, a type and a screen of its own.
 *
 * The READMEs install the packages from npm. Here a registry this script runs
 * stands in for it and serves the tarballs, so the app gets what is about to be
 * published and not what already is. A second app has the server package alone.
 * This cannot prove what npm will then hold.
 *
 * Needs the Postgres and object store `make up` starts. It makes a database of
 * its own and drops it, and stops only what it started. Set
 * KEEP_VERIFY_FOLDER=1 to keep the app and the tarballs.
 */

const REPOSITORY = fileURLToPath(new URL('.', import.meta.url))
const PACKAGES = ['packages/server', 'packages/web'] as const
const FORK = 'packages/better-auth-oauth-provider'
/** The name the fork is installed under, which cimd imports. */
const PROVIDER = UPSTREAM_NAME
/** Another Better Auth release, which the plugins' peer ranges also allow. Change it if the server moves to it. */
const OTHER_VERSION = '1.7.31'

/** What an app could add that leaves the server and the plugins on different copies, and what the refusal must say. */
const BAD_INSTALLS: readonly { readonly what: string; readonly fields: Readonly<Record<string, Readonly<Record<string, string>>>>; readonly found: string; readonly refusal: string }[] = [
  { what: 'the original OAuth provider beside the fork', fields: { dependencies: { [PROVIDER]: readUpstreamVersion(), 'better-auth': readUpstreamVersion(), '@better-auth/core': readUpstreamVersion() } }, found: `one copy of ${PROVIDER}`, refusal: `one copy of ${PROVIDER}` },
  { what: 'the original OAuth provider in place of the fork', fields: { overrides: { [PROVIDER]: readUpstreamVersion() } }, found: 'is not the fork', refusal: `${PROVIDER} must be @velvet-tiger/better-auth-oauth-provider` },
  { what: 'another better-auth', fields: { dependencies: { 'better-auth': OTHER_VERSION } }, found: 'one copy of better-auth', refusal: 'one copy of better-auth' },
  { what: 'another @better-auth/core', fields: { dependencies: { '@better-auth/core': OTHER_VERSION } }, found: 'one copy of @better-auth/core', refusal: 'one copy of @better-auth/core' },
]
const START_TIMEOUT_MS = 120_000
const STOP_TIMEOUT_MS = 15_000

/** Classes only core's screens use here, and Tailwind generates, so they are in the CSS only if Tailwind scanned the installed package. */
const CORE_CLASSES = ['bg-surface-sunken', 'text-ink-faint', 'bg-success-soft'] as const

/** What a package may hold at its top level. */
const PACKED_ROOTS = new Set(['bin', 'dist', 'CHANGELOG.md', 'LICENSE', 'README.md', 'package.json'])
const FORK_ROOTS = new Set(['dist', 'LICENSE.md', 'README.md', 'package.json'])

const NOT_FOR_RELEASE = [/\.test\./u, /fixture/iu, /(^|\/)design\//u, /_snapshot\.json$/u, /(^|\/)\.env/u, /\.map$/u, /(?<!\.d)\.tsx?$/u]

/** Text no published file may hold. */
const FORBIDDEN_TEXT: readonly (readonly [string, RegExp])[] = [
  ['an organisation that uses Lumen', /literad|nextrad|aurabox/iu],
  ['a ticket number, which a reader outside cannot look up', /\b(?:VEL|LIT)-\d/u],
  ['a path on this machine', new RegExp([homedir(), REPOSITORY, '/Users/[a-z]', '/home/[a-z]'].map((path) => path.replaceAll('.', '\\.')).join('|'), 'u')],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/u],
  ['a secret', /\b(?:AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{30,}|sk-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|GOCSPX-[A-Za-z0-9_-]{10,}|eyJ[A-Za-z0-9_-]{20,}\.eyJ)/u],
  ['a database address with a password', /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^\s/:@'"`$]+:[^\s/@'"`$]+@/iu],
]

function report(message: string): void {
  process.stdout.write(`${message}\n`)
}

type Environment = Readonly<Record<string, string | undefined>>

/** The settings `make up` wrote. The environment wins, then `.env.local`. */
function readSettings(): Environment {
  const read = (name: string): Environment => {
    const path = join(REPOSITORY, 'apps/literad', name)

    return existsSync(path) ? parseEnv(readFileSync(path, 'utf8')) : {}
  }

  return { ...read('.env'), ...read('.env.local'), ...process.env }
}

function setting(settings: Environment, name: string): string {
  const value = settings[name]
  check(value !== undefined && value !== '', `${name} is not set. Run this through \`make verify-packages\`, which starts Postgres and the object store.`)

  return value
}

/**
 * The variables npm, the compiler and Node need: where things are, and how to
 * reach the registry. The app installs whatever is newest in each range, so it
 * gets no other variable, which could hold a token. It also reads its settings
 * from its own files alone, and never asks for `lumen-source`.
 */
const TOOL_VARIABLES = new Set(
  ['PATH', 'HOME', 'TMPDIR', 'LANG', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'].concat(
    ['REGISTRY', 'USERCONFIG', 'CACHE', 'CAFILE', 'PROXY', 'HTTPS_PROXY', 'NOPROXY'].map((name) => `NPM_CONFIG_${name}`),
  ),
)

/** Matched in capitals, because proxy and npm variables are written both ways. */
function toolEnvironment(): Environment {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => TOOL_VARIABLES.has(name.toUpperCase())))
}

type RunOptions = { readonly cwd: string; readonly env: Environment }
type RunResult = { readonly code: number | null; readonly output: string }

function run(command: string, args: readonly string[], { cwd, env }: RunOptions): RunResult {
  const { status, stdout, stderr, error } = spawnSync(command, args, { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

  if (error !== undefined) {
    throw new VerifyError(`Could not run ${command}: ${error.message}`)
  }

  return { code: status, output: `${stdout}${stderr}` }
}

/** Runs a command that must exit 0, and answers with what it printed. */
function mustRun(command: string, args: readonly string[], options: RunOptions): string {
  const { code, output } = run(command, args, options)
  check(code === 0, `${basename(command)} ${args.join(' ')} exited ${code}.\n${output}`)

  return output
}

function filesUnder(folder: string): readonly string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1))
}

type Manifest = {
  readonly name: string
  readonly version: string
  readonly dependencies?: Readonly<Record<string, string>>
  readonly devDependencies?: Readonly<Record<string, string>>
  readonly peerDependencies?: Readonly<Record<string, string>>
}

/** The package.json in `folder`, which npm has already read. */
function readManifest(folder: string): Manifest {
  return JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
}

type Packed = { readonly name: string; readonly tarball: string; readonly folder: string; readonly readme: string }

function buildAndPack(source: string, scratch: string): Packed {
  const { name, version } = readManifest(join(REPOSITORY, source))
  const env = toolEnvironment()
  mustRun('npm', ['run', 'build', '--if-present', '--workspace', source], { cwd: REPOSITORY, env })
  mustRun('npm', ['pack', '--workspace', source, '--pack-destination', scratch], { cwd: REPOSITORY, env })

  const tarball = join(scratch, `${name.replace('@', '').replace('/', '-')}-${version}.tgz`)
  const unpacked = join(scratch, basename(source))
  mkdirSync(unpacked)
  execFileSync('tar', ['-xzf', tarball, '-C', unpacked])

  const folder = join(unpacked, 'package')

  return { name, tarball, folder, readme: readFileSync(join(folder, 'README.md'), 'utf8') }
}

function checkFiles({ name, tarball, folder }: Packed, roots: ReadonlySet<string>): void {
  const files = filesUnder(folder)
  const bytes = files.reduce((total, file) => total + readFileSync(join(folder, file)).length, 0)
  const problems = files.flatMap((file) => {
    const text = readFileSync(join(folder, file), 'utf8')

    return [
      ...(roots.has(file.split('/')[0] ?? '') ? [] : [`${file} is not one of ${[...roots].join(', ')}`]),
      ...NOT_FOR_RELEASE.filter((pattern) => pattern.test(file)).map((pattern) => `${file} matches ${pattern}`),
      ...FORBIDDEN_TEXT.filter(([, pattern]) => pattern.test(text)).map(([what]) => `${file} holds ${what}`),
    ]
  })

  check(problems.length === 0, `${name} packs files it must not:\n  ${problems.join('\n  ')}`)
  report(`packed ${name}: ${files.length} files, ${readFileSync(tarball).length} bytes packed, ${bytes} bytes unpacked`)
}

function checkPacked(packed: Packed): void {
  checkFiles(packed, PACKED_ROOTS)
  check(readFileSync(join(packed.folder, 'LICENSE'), 'utf8') === readFileSync(join(REPOSITORY, 'LICENSE'), 'utf8'), `${packed.name}'s LICENSE is not the repository's.`)
}

/** The first file of `wanted` that `folder` lacks or holds with other bytes. */
function firstDifference(folder: string, wanted: string): string | undefined {
  const files = new Set([...filesUnder(folder), ...filesUnder(wanted)])

  return [...files].find((file) => !existsSync(join(folder, file)) || !existsSync(join(wanted, file)) || !readFileSync(join(folder, file)).equals(readFileSync(join(wanted, file))))
}

/** The tarball the fork is made from is the one npm serves, which `check-fork.ts` cannot know. */
function checkUpstreamTarball(source: string): void {
  const release = `${UPSTREAM_NAME}@${readUpstreamVersion()}`
  const served = mustRun('npm', ['view', release, 'dist.integrity', '--loglevel=error'], { cwd: REPOSITORY, env: toolEnvironment() }).trim()
  const [name = ''] = readdirSync(join(source, 'upstream'))
  const kept = `sha512-${createHash('sha512').update(readFileSync(join(source, 'upstream', name))).digest('base64')}`
  check(served === kept, `npm serves ${release} as ${served || 'nothing'}, and upstream/${name} is ${kept}.`)
  report(`upstream/${name} is the tarball npm serves for ${release}`)
}

/** The fork in the repository is upstream plus the patch, and the tarball holds that. */
function checkForkPacked(fork: Packed): void {
  const source = join(REPOSITORY, FORK)
  checkUpstreamTarball(source)
  report(mustRun(process.execPath, ['check-fork.ts'], { cwd: source, env: toolEnvironment() }).trim())
  checkFiles(fork, FORK_ROOTS)
  const different = firstDifference(join(fork.folder, 'dist'), join(source, 'dist'))
  check(different === undefined, `The packed fork's dist/${different} is not the repository's.`)
}

/** Every folder of an installed app that holds the package, by its folder's name or its own. */
function installedCopies(app: string, names: readonly string[]): readonly string[] {
  return readdirSync(app, { recursive: true, encoding: 'utf8' })
    .filter((path) => /(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/u.test(path))
    .map(dirname)
    .filter((folder) => names.some((name) => folder.endsWith(`node_modules/${name}`)) || names.includes(readManifest(join(app, folder)).name))
}

/** The one copy the app has of a package. */
function onlyCopy(app: string, names: readonly [string, ...string[]]): string {
  const copies = installedCopies(app, names)
  const [only] = copies
  check(only !== undefined && copies.length === 1, `The app must have one copy of ${names[0]}. It has ${copies.length}:\n  ${copies.join('\n  ')}`)

  return join(app, only)
}

/**
 * The app has one copy of each Better Auth package the plugins share, at the
 * server's version, and its OAuth provider is the fork. npm adds a second copy
 * without a word when an app's package.json lets it.
 */
function checkBetterAuth(app: string, server: Packed, fork: Packed): void {
  const { dependencies = {} } = readManifest(server.folder)

  for (const name of ['better-auth', '@better-auth/core'] as const) {
    const { version } = readManifest(onlyCopy(app, [name]))
    check(version === dependencies[name], `The app has ${name} ${version}, and the server needs ${dependencies[name]}.`)
  }

  const provider = onlyCopy(app, [PROVIDER, fork.name])
  const different = firstDifference(join(provider, 'dist'), join(fork.folder, 'dist'))
  check(different === undefined, `The app's ${PROVIDER} is not the fork: dist/${different} differs. It is ${readManifest(provider).name}@${readManifest(provider).version}.`)

  const fromServer = createRequire(join(app, 'node_modules', server.name, 'package.json'))
  const fromCimd = createRequire(fromServer.resolve('@better-auth/cimd'))

  for (const [who, load] of [['The server', fromServer], ['cimd', fromCimd]] as const) {
    for (const specifier of [PROVIDER, `${PROVIDER}/internal`]) {
      check(load.resolve(specifier).startsWith(join(provider, 'dist')), `${who} loads ${specifier} from ${load.resolve(specifier)}, not from the fork.`)
    }
  }
}

/**
 * Every package the packed files import is one an install of this package
 * brings. The app could have it for its own reasons, which would hide a gap.
 */
function checkImportsDeclared({ name, folder }: Packed): void {
  const { dependencies = {}, peerDependencies = {} } = readManifest(folder)
  const declared = new Set([name, ...Object.keys(dependencies), ...Object.keys(peerDependencies)])
  const imported = filesUnder(folder).flatMap((file) => importedPackages(file, readFileSync(join(folder, file), 'utf8')).map((found) => ({ file, ...found })))
  const undeclared = imported.filter((found) => !declared.has(found.name))

  check(imported.length > 0, `Found no import in ${name}.`)
  check(undeclared.length === 0, `${name} imports packages its package.json does not declare:\n  ${undeclared.map(({ file, specifier }) => `${file}: ${specifier}`).join('\n  ')}`)
}

/** Every font has its licence beside it, and the stylesheet uses it. */
function checkFonts(web: Packed): void {
  const fonts = filesUnder(join(web.folder, 'dist/fonts'))
  const styles = readFileSync(join(web.folder, 'dist/styles.css'), 'utf8')
  const faces = fonts.filter((file) => file.endsWith('.ttf'))

  check(faces.length > 0, 'The web package ships no font.')

  for (const face of faces) {
    check(styles.includes(`./fonts/${face}`), `styles.css does not use ${face}.`)
    check(fonts.includes(`${face.split('-')[0]}-OFL.txt`), `${face} has no licence beside it.`)
  }
}

function checkMigrationsPacked(server: Packed): void {
  const source = join(REPOSITORY, 'packages/server/src/db/migrations')
  const packed = join(server.folder, 'dist/db/migrations')
  const wanted = filesUnder(source).filter((file) => !file.endsWith('_snapshot.json'))

  check(wanted.length > 1, 'No migrations in the source.')
  check(filesUnder(packed).length === wanted.length, `The server package holds ${filesUnder(packed).length} migration files, not ${wanted.length}.`)

  for (const file of wanted) {
    check(readFileSync(join(packed, file)).equals(readFileSync(join(source, file))), `The packed ${file} differs from the source.`)
  }
}

/** The app's own classes prove nothing if core uses them too, and core's prove nothing if its stylesheet writes them out. */
function checkAppClassesAreNew(web: Packed): void {
  const text = filesUnder(join(web.folder, 'dist'))
    .filter((file) => file.endsWith('.js'))
    .map((file) => readFileSync(join(web.folder, 'dist', file), 'utf8'))
    .join('\n')
  const styles = readFileSync(join(web.folder, 'dist/styles.css'), 'utf8')

  for (const name of [APP_ONLY_CLASS, APP_THEME_CLASS]) {
    check(!text.includes(name), `Core uses ${name} now. Pick another class in verify-packages-app.ts.`)
  }

  for (const name of CORE_CLASSES) {
    check(text.includes(name), `Core no longer uses ${name}. Pick another class in verify-packages.ts.`)
    check(!styles.includes(`.${name}`), `styles.css writes ${name} by hand, so finding it proves nothing. Pick another class in verify-packages.ts.`)
  }
}

function writeApp(app: string, files: AppFiles): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(app, file)), { recursive: true })
    writeFileSync(join(app, file), text)
  }
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  check(address !== null && typeof address === 'object', 'The system gave no free port.')

  return address.port
}

type Started = { readonly child: ChildProcess; readonly output: () => string }

const started: Started[] = []

function start(args: readonly string[], { cwd, env }: RunOptions): Started {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()))
  const entry = { child, output: () => output }
  started.push(entry)

  return entry
}

function hasExited({ child }: Started): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

/** Stops a process this script started, and answers with its exit code. */
async function stop(entry: Started): Promise<number | null> {
  if (!hasExited(entry)) {
    entry.child.kill('SIGTERM')
    const deadline = Date.now() + STOP_TIMEOUT_MS

    while (!hasExited(entry) && Date.now() < deadline) {
      await delay(50)
    }

    if (!hasExited(entry)) {
      entry.child.kill('SIGKILL')
    }
  }

  return entry.child.exitCode
}

async function waitFor(what: string, entry: Started, ready: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS

  while (!(await ready())) {
    check(!hasExited(entry), `${what} stopped before it was ready.\n${entry.output()}`)
    check(Date.now() < deadline, `${what} was not ready in ${START_TIMEOUT_MS / 1000} seconds.\n${entry.output()}`)
    await delay(200)
  }
}

/** True once the address answers at all. */
async function answers(url: string): Promise<boolean> {
  try {
    await fetch(url)
    return true
  } catch (error: unknown) {
    // `fetch` rejects with a TypeError while nothing listens.
    if (error instanceof TypeError) {
      return false
    }

    throw error
  }
}

async function get(url: string, headers: Readonly<Record<string, string>> = {}): Promise<string> {
  const response = await fetch(url, { headers })
  const text = await response.text()
  check(response.status === 200, `${url} answered ${response.status}.\n${text.slice(0, 500)}`)

  return text
}

function checkCss(where: string, css: string): void {
  // CSS escapes `[`, and the dev server escapes that again, so an arbitrary class is matched up to it.
  const missing = [...CORE_CLASSES, APP_ONLY_CLASS, APP_THEME_CLASS].map((name) => name.split('[')[0] ?? name).filter((name) => !css.includes(`.${name}`))

  check(missing.length === 0, `The CSS from ${where} has no rule for ${missing.join(', ')}.`)
  check(!css.includes('@source') && !css.includes('@theme'), `Tailwind did not compile the CSS from ${where}.`)
}

/** The first path in `text` that `pattern` captures. */
function pathIn(text: string, pattern: RegExp, what: string): string {
  const path = pattern.exec(text)?.[1]
  check(path !== undefined, `Found no ${what} in:\n${text.slice(0, 1000)}`)

  return path
}

async function checkServer(origin: string): Promise<void> {
  await get(`${origin}/healthz`)
  const page = await get(`${origin}/`)
  check(page.includes('id="root"'), 'The server does not serve the app’s page at /.')
  checkCss('the server', await get(origin + pathIn(page, /href="([^"]+\.css)"/u, 'stylesheet')))
  await get(origin + pathIn(page, /src="([^"]+\.js)"/u, 'script'))
}

async function checkDevServer(origin: string): Promise<void> {
  check((await get(`${origin}/`)).includes('/main.tsx'), 'The dev server does not serve the app’s page at /.')
  await get(`${origin}/healthz`)
  const main = await get(`${origin}/main.tsx`)
  const library = await get(origin + pathIn(main, /from "([^"]*lumen-web[^"]*)"/u, 'import of the web package'))
  check(library.includes('mountLumen'), 'The dev server does not serve the web package.')
  // Vite answers with a script for a stylesheet a script imports, as a browser asks for it.
  const css = await get(`${origin}/styles.css`, { 'sec-fetch-dest': 'script' })
  checkCss('the dev server', css)
  await get(origin + pathIn(css, /(\/[^"'\\()]+\.ttf)/u, 'font'))
}

type App = {
  readonly folder: string
  readonly server: Packed
  readonly fork: Packed
  readonly env: Environment
  readonly database: ScratchDatabase
  /** Where the app's settings put the server. */
  readonly origin: string
  /** The server package's README, which says how to start the app. */
  readonly readme: string
}

/** Installs what the app's package.json names, and checks its types. */
function install({ folder, env, server, fork }: App): void {
  const options = { cwd: folder, env }
  mustRun('npm', ['install', '--no-audit', '--no-fund'], options)
  check(!existsSync(join(folder, 'node_modules/vitest')), 'Installing the packages also installed Vitest.')
  checkBetterAuth(folder, server, fork)

  for (const config of ['tsconfig.json', 'tsconfig.web.json']) {
    mustRun(join(folder, 'node_modules/.bin/tsc'), ['--project', config], options)
  }
}

async function startServer({ folder, env, readme, origin }: App): Promise<Started> {
  const server = start(readmeNodeArguments(readme, 'src/server/server.ts'), { cwd: folder, env })
  await waitFor('The server', server, () => answers(`${origin}/healthz`))

  return server
}

function buildUi({ folder, env }: App): void {
  mustRun(join(folder, 'node_modules/.bin/vite'), ['build'], { cwd: folder, env })
}

/** Runs the app's built script against its server, with nobody signed in. */
async function checkSignInScreen({ folder, env, origin }: App): Promise<void> {
  const script = pathIn(await get(`${origin}/`), /src="([^"]+\.js)"/u, 'script')
  const shown = mustRun(process.execPath, [join(REPOSITORY, 'verify-packages-page.ts'), join(folder, 'dist/web', script), `${origin}/`], { cwd: REPOSITORY, env })

  check(shown.includes('Sign in to Acme Notes\nSign in with Google\n'), `The built page does not show the sign-in screen with the app’s name. It shows:\n${shown}`)
}

/**
 * Runs the app's built page as an owner would see it, on the web README's
 * screen and on a person's page, which has its panel. The rotas come from the
 * app's own routes.
 */
async function checkComponents({ folder, env, origin, database }: App, key: string): Promise<void> {
  const [workspace] = await database.db.execute<{ id: string }>("select id from workspace where slug = 'head-office'")
  const [person] = await database.db.execute<{ id: string }>("select id from record where type = 'person' and title = 'Robin'")
  check(workspace !== undefined && person !== undefined, 'The app has no workspace or no person to show.')
  const session = JSON.stringify({
    account: { name: 'Person', email: 'person@example.com' },
    canViewAuditLog: false,
    platformAdmin: false,
    workspaces: [{ id: workspace.id, slug: 'head-office', name: 'Head office', role: 'owner' }],
  })
  const script = join(folder, 'dist/web', pathIn(await get(`${origin}/`), /src="([^"]+\.js)"/u, 'script'))

  for (const [what, path, heading, text] of [
    ['screen', '/w/head-office/rota', 'Rotas in Head office', 'Reception'],
    ['panel', `/w/head-office/people/${person.id}`, 'Robin', 'No rota names Robin.'],
  ] as const) {
    const shown = mustRun(process.execPath, [join(REPOSITORY, 'verify-packages-page.ts'), script, `${origin}${path}`, session, text], { cwd: REPOSITORY, env: { ...env, VERIFY_API_KEY: key } })
    check(shown.startsWith(`${heading}\n`) && shown.includes(text), `The built page does not show the README’s ${what}. It shows:\n${shown}`)
  }

  report('the built page shows the app’s own screen, and its panel on a person, with rows from the app’s own routes')
}

/** Follows the READMEs as they are, to an app with no table and so no migrations folder. */
async function checkReadmeApp(app: App): Promise<void> {
  const options = { cwd: app.folder, env: app.env }
  const lumen = (...args: readonly string[]) => mustRun('npx', ['--no-install', 'lumen', ...args], options)
  install(app)
  report('the app the READMEs describe installs the packed packages by name, with one copy of each Better Auth package, and typechecks')

  buildUi(app)
  lumen('migrate')
  const [tracking] = await app.database.db.execute<{ found: string | null }>("select to_regclass('drizzle.__drizzle_instance_migrations')::text as found")
  check(tracking?.found === null, 'migrate ran an instance step for an app with no migrations folder.')
  lumen('seed')

  const server = await startServer(app)
  await checkSignInScreen(app)
  check((await stop(server)) === 0, `The server did not stop cleanly.\n${server.output()}`)
  report('with no migrations folder, it migrates, seeds, builds, starts and shows the sign-in screen')
}

/** `body` must fail a check, and say `problem`. */
function checkRefused(what: string, folder: string, problem: string, body: () => void): void {
  try {
    body()
  } catch (error: unknown) {
    if (error instanceof VerifyError && error.message.includes(problem)) {
      return
    }

    throw error
  }

  throw new VerifyError(`This script found nothing wrong with ${what}, in ${folder}.`)
}

/**
 * Installs the server package alone:
 * nothing but the server's alias names the fork. Then adds what would leave two
 * copies, and sees both this script and Lumen itself refuse each.
 */
function checkAlias(scratch: string, server: Packed, fork: Packed, readme: AppFiles): void {
  const env = toolEnvironment()

  const installApp = (name: string, fields: Readonly<Record<string, Readonly<Record<string, string>>>>, flags: readonly string[] = []) => {
    const folder = join(scratch, name)
    const manifest = { ...JSON.parse(readme['package.json'] ?? ''), ...fields, dependencies: { ...fields.dependencies, [server.name]: readManifest(server.folder).version } }
    writeApp(folder, { ...readme, 'package.json': `${JSON.stringify(manifest)}\n` })
    mustRun('npm', ['install', '--no-audit', '--no-fund', ...flags], { cwd: folder, env })

    return folder
  }

  checkBetterAuth(installApp('alias', {}), server, fork)
  checkBetterAuth(installApp('alias-strict', {}, ['--strict-peer-deps']), server, fork)
  report('the server alone finds the fork by its alias in a registry, with one copy of each Better Auth package, in a default and a strict install')

  const { dependencies = {} } = readManifest(server.folder)
  const lines = Object.fromEntries([PROVIDER, 'better-auth', '@better-auth/core'].map((name) => [name, dependencies[name] ?? '']))
  checkBetterAuth(installApp('named', { dependencies: lines }), server, fork)
  report('the lines the fork’s README and the refusal below give an app leave one copy of each')

  BAD_INSTALLS.forEach(({ what, fields, found, refusal }, index) => {
    const folder = installApp(`bad-${index}`, fields)
    checkRefused(what, folder, found, () => checkBetterAuth(folder, server, fork))

    // The app has no settings, so a start that got past the install would name those instead.
    for (const command of [['src/server/server.ts'], ['src/server/worker.ts'], ['node_modules/.bin/lumen', 'member', 'person@example.com', 'head-office', 'owner']]) {
      const { code, output } = run(process.execPath, command, { cwd: folder, env })
      check(code === 1 && output.includes(refusal) && output.trim().split('\n').length === 1, `With ${what}, ${command.join(' ')} must refuse in one line that says "${refusal}". It exited ${code}:\n${output}`)
    }

    report(`with ${what}, this script, the server, the worker and lumen member each refuse`)
  })

}

/** Runs `check` with drizzle-kit out of the way, as in an app that never installed it. */
function withoutDrizzleKit(folder: string, body: () => void): void {
  const installed = join(folder, 'node_modules/drizzle-kit')
  const aside = join(folder, 'node_modules/.drizzle-kit-aside')
  renameSync(installed, aside)

  try {
    body()
  } finally {
    renameSync(aside, installed)
  }
}

async function countRows(database: ScratchDatabase, table: string): Promise<number> {
  const [row] = await database.db.execute<{ count: number }>(`select count(*)::int as count from ${table}`)

  return row?.count ?? 0
}

/** Each command that changes who may sign in, and the row it must leave. */
async function checkAccountCommands({ folder, env, database }: App): Promise<void> {
  const account = "(select id from \"user\" where email = 'person@example.com')"
  const steps: readonly (readonly [readonly string[], string])[] = [
    [['invite', 'person@example.com'], "invitation where email = 'person@example.com' and revoked_at is null"],
    [['bootstrap', 'first@example.com'], "invitation where email = 'first@example.com' and pending_admin_grant = 'command'"],
    [['revoke', 'person@example.com'], "invitation where email = 'person@example.com' and revoked_at is not null"],
    [['reinstate', 'person@example.com'], "invitation where email = 'person@example.com' and revoked_at is null"],
    [['admin', 'person@example.com'], `platform_admin where account_id = ${account}`],
    [['member', 'person@example.com', 'head-office', 'owner'], `workspace_member where role = 'owner' and user_id = ${account}`],
  ]
  // `admin` and `member` need an account, which only a sign-in with Google makes.
  await database.db.execute("insert into \"user\" (id, name, email, email_verified) values ('person', 'Person', 'person@example.com', true)")

  for (const [args, rows] of steps) {
    const before = await countRows(database, rows)
    mustRun(join(folder, 'node_modules/.bin/lumen'), args, { cwd: folder, env })
    check(before === 0 && (await countRows(database, rows)) === 1, `lumen ${args.join(' ')} did not write its row: ${rows}`)
  }
}

async function checkCommands(app: App): Promise<void> {
  const { folder, env, database } = app
  const options = { cwd: folder, env }
  const lumen = join(folder, 'node_modules/.bin/lumen')

  withoutDrizzleKit(folder, () => {
    const { code, output } = run(lumen, ['db-generate-instance'], options)
    check(code === 1 && output.includes('npm install --save-dev drizzle-kit'), `Without drizzle-kit, db-generate-instance exited ${code}.\n${output}`)
  })

  check(!existsSync(join(folder, 'src/server/db/migrations')), 'The app has a migrations folder before db-generate-instance, so nothing shows that the command creates it.')
  mustRun(lumen, ['db-generate-instance'], options)
  // The second run reads the snapshot the first one wrote.
  const unchanged = mustRun(lumen, ['db-generate-instance'], options)
  check(unchanged.includes('No schema changes'), `Running db-generate-instance again did not find the schema unchanged.\n${unchanged}`)
  const migrations = filesUnder(join(folder, 'src/server/db/migrations')).filter((file) => file.endsWith('.sql'))
  const sql = migrations.map((file) => readFileSync(join(folder, 'src/server/db/migrations', file), 'utf8')).join('\n')
  check(migrations.length === 1 && sql.includes('CREATE TABLE "acme_rota"'), 'db-generate-instance did not write one migration with the app’s table.')
  check(sql.split('CREATE TABLE').length === 2 && sql.includes('REFERENCES "public"."workspace"("id")'), `The app's migration creates a core table, or references none.\n${sql}`)

  const applied = async () => [await countRows(database, 'drizzle.__drizzle_migrations'), await countRows(database, 'drizzle.__drizzle_instance_migrations')]
  mustRun(lumen, ['migrate'], options)
  const first = await applied()
  mustRun(lumen, ['migrate'], options)
  check(first.join() === (await applied()).join() && first[1] === 1, 'Running migrate again applied a migration again.')
  await countRows(database, 'acme_rota')
  await countRows(database, 'pgboss.job')

  mustRun(lumen, ['seed'], options)
  const seeded = await countRows(database, 'workspace')
  const again = mustRun(lumen, ['seed'], options)
  check(seeded === 1 && (await countRows(database, 'workspace')) === 1 && again.includes('Nothing changed'), `Running seed again changed something.\n${again}`)
  report('lumen db-generate-instance creates the migrations folder, and it, migrate and seed work, each run twice')

  await checkAccountCommands(app)
  report('lumen invite, bootstrap, revoke, reinstate, admin and member each change their row')

  mustRun(process.execPath, ['--env-file=.env.local', 'src/server/checkMigrations.ts'], options)
  report('the testing entry works with no test runner installed')
}

/** An editor's API key for the person the account commands made an owner. */
async function makeApiKey({ database }: App): Promise<string> {
  // Making a key asks neither of these. They are for checking one.
  const unused = () => Promise.reject(new Error('Making a key does not check one.'))
  const keys = createApiKeyService({ db: database.db, auth: { verifyApiKey: unused }, access: { allowedDomains: [], isInvited: unused }, now: () => new Date() })
  const made = await keys.createMine({ actor: { kind: 'account', account: { id: 'person', name: 'Person', email: 'person@example.com' } }, surface: 'ui' }, { name: 'verify-packages', role: 'editor' })
  check(made.kind === 'ok', 'Could not make an API key.')

  return made.value.secret
}

type Call = (path: string, body?: unknown, sent?: Readonly<Record<string, string>>, method?: string) => Promise<{ readonly status: number; readonly text: string }>

/** The README's operations on one rota, and the refusals it says they give. "Front desk" and "Night desk" exist. */
async function checkOneRota(rotas: string, id: string, call: Call): Promise<void> {
  const answers: readonly (readonly [string, Awaited<ReturnType<Call>>, number, string])[] = [
    ['a rota by id', await call(`${rotas}/${id}`), 200, 'Front desk'],
    ['a rota that is not there', await call(`${rotas}/nothing`), 404, 'not_found'],
    ['a taken title', await call(rotas, { title: 'Front desk' }), 409, 'title_taken'],
    ['a rename to a taken title', await call(`${rotas}/${id}`, { title: 'Night desk' }, undefined, 'PATCH'), 409, 'title_taken'],
    ['a rename', await call(`${rotas}/${id}`, { title: 'Reception' }, undefined, 'PATCH'), 200, 'Reception'],
    ['a later page', await call(`${rotas}?offset=1`), 200, '"total":2'],
  ]

  for (const [what, { status, text }, expected, holds] of answers) {
    check(status === expected && text.includes(holds), `The extension answered ${status} for ${what}: ${text}`)
  }
}

/** Calls the routes and the tools the README's app adds, as its own API key's holder would. */
async function checkExtension(app: App, key: string): Promise<void> {
  const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
  const call = async (path: string, body?: unknown, sent: Readonly<Record<string, string>> = headers, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(`${app.origin}${path}`, { method, headers: sent, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

    return { status: response.status, text: await response.text() }
  }
  const tool = (name: string, args: Readonly<Record<string, unknown>>) => call('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  const rotas = '/v1/ext/rota/workspaces/head-office/rotas'

  const added = await call(rotas, { title: 'Front desk' })
  check(added.status === 200 && added.text.includes('Front desk'), `The extension's POST answered ${added.status}: ${added.text}`)
  const [workspace] = await app.database.db.execute<{ id: string }>("select id from workspace where slug = 'head-office'")
  const addedByTool = await tool('ext_rota_add', { workspace_id: workspace?.id, title: 'Night desk', change_summary: 'Add the night desk', sources: ['verify-packages'] })
  check(addedByTool.status === 200 && addedByTool.text.includes('Night desk'), `ext_rota_add answered ${addedByTool.status}: ${addedByTool.text}`)

  for (const [what, { status, text }] of [['GET', await call(rotas)], ['ext_rota_list', await tool('ext_rota_list', { workspace_id: workspace?.id })]] as const) {
    check(status === 200 && text.includes('Front desk') && text.includes('Night desk'), `The extension's ${what} answered ${status}: ${text}`)
  }

  const [frontDesk] = await app.database.db.execute<{ id: string }>("select id from acme_rota where title = 'Front desk'")
  await checkOneRota(rotas, frontDesk?.id ?? 'missing', call)
  check((await call(rotas, undefined, {})).status === 401, 'The extension’s route answers a request with no credential.')
  check((await countRows(app.database, "audit_entry where action = 'extension.changed'")) === 3, 'The extension’s three writes did not leave three audit entries.')
  report('the app’s own routes and tools read, add and rename rows with an API key, and the audit log has every write')
}

const DESK_TOKEN = 'verify-packages-desk'

/** The help desk the README's provider reads, with one ticket. Answers with its address. */
async function startDesk(): Promise<string> {
  const ticket = { id: '41', title: 'Printer offline', state: 'Open' }
  const desk = createHttpServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://desk')
    const found = pathname === '/api/tickets/41' ? ticket : pathname === '/api/tickets' && searchParams.get('q') === 'printer' ? [ticket] : null
    const status = request.headers.authorization !== `Bearer ${DESK_TOKEN}` ? 401 : found === null ? 404 : 200
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(status === 200 ? found : {}))
  })
  await new Promise<void>((resolve) => desk.listen(0, '127.0.0.1', resolve))
  // It must not keep this script running once the checks are done.
  desk.unref()
  const address = desk.address()
  check(address !== null && typeof address === 'object', 'The stand-in help desk has no port.')

  return `http://127.0.0.1:${address.port}`
}

/** Points a vendor at a ticket through the README's provider, and sees that the app has no Kelpie. */
async function checkProvider({ origin }: App, key: string): Promise<void> {
  const send = async (path: string, body?: unknown, headers: Readonly<Record<string, string>> = {}) => {
    const response = await fetch(`${origin}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

    return { status: response.status, text: await response.text() }
  }
  const records = '/v1/workspaces/head-office/records'
  const create = async (body: Readonly<Record<string, unknown>>): Promise<string> => {
    const { status, text } = await send(records, { status: 'active', body: '', fields: {}, ...body })
    check(status === 201, `Creating a ${String(body.type)} answered ${status}: ${text}`)

    return JSON.parse(text).record.id
  }
  const ownerId = await create({ type: 'person', title: 'Robin', classification: 'personal_information', fields: { email: 'robin@example.com' } })
  const vendor = `${records}/${await create({ type: 'vendor', title: 'Printers Ltd', ownerId, classification: 'internal', fields: { contractingEntities: ['acme'], renewalDate: '2027-07-01' } })}`
  const refs = `${vendor}/external-refs`

  const found = await send(`${refs}/search?provider=acme_desk&objectType=ticket&q=printer`)
  check(found.status === 200 && found.text.includes('Printer offline'), `Searching the desk answered ${found.status}: ${found.text}`)
  const added = await send(refs, { provider: 'acme_desk', objectType: 'ticket', address: '41' }, { 'if-match': '"1"' })
  check(added.status === 201 && added.text.includes('Printer offline'), `Adding a ticket answered ${added.status}: ${added.text}`)
  const missing = await send(refs, { provider: 'acme_desk', objectType: 'ticket', address: '42' }, { 'if-match': '"2"' })
  check(missing.status !== 201 && missing.text.includes('external_not_found'), `Adding a ticket the desk does not have answered ${missing.status}: ${missing.text}`)
  check((await send(vendor)).text.includes('Printer offline'), 'The vendor does not show its ticket.')

  const guide = await send('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'lumen_guide', arguments: {} } })
  check(guide.text.includes('Acme Desk') && !/kelpie/iu.test(guide.text), `The guide for agents does not name the app's system alone: ${guide.text}`)
  check((await send('/v1/workspaces/head-office/kelpie')).status === 404, 'An app without Kelpie answers its route.')
  report('the app’s own provider is searched and a vendor points at its ticket, with no Kelpie and no SECRET_ENCRYPTION_KEY')
}

async function checkRunningApp(app: App): Promise<void> {
  const { folder, env, origin, readme } = app
  const options = { cwd: folder, env }
  buildUi(app)
  const server = await startServer(app)
  await checkServer(origin)
  report('the built server serves /healthz, the page and the CSS with core’s classes and the app’s')
  const key = await makeApiKey(app)
  await checkExtension(app, key)
  await checkProvider(app, key)
  await checkComponents(app, key)

  const devPort = await freePort()
  const devOrigin = `http://127.0.0.1:${devPort}`
  const dev = start([join(folder, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(devPort), '--strictPort'], options)
  await waitFor('The Vite dev server', dev, () => answers(devOrigin))
  await checkDevServer(devOrigin)
  await stop(dev)
  report('the Vite dev server serves the same, and the package from node_modules')

  // The README says only the server needs the desk's settings.
  const { DESK_ADDRESS: _address, DESK_TOKEN: _token, ...workerEnv } = env
  const worker = start(readmeNodeArguments(readme, 'src/server/worker.ts'), { cwd: folder, env: workerEnv })
  await waitFor('The worker', worker, () => Promise.resolve(worker.output().includes('worker started')))
  check((await stop(worker)) === 0, `The worker did not stop cleanly.\n${worker.output()}`)
  check((await stop(server)) === 0, `The server did not stop cleanly.\n${server.output()}`)
  report('the worker starts, and both stop cleanly')
}

/** The app's settings: this checkout's containers, a database of its own, a stand-in help desk, and made-up sign-in values. */
function appSettings(settings: Environment, database: ScratchDatabase, port: number, desk: string): Readonly<Record<string, string>> {
  return {
    DATABASE_URL: database.url,
    TEST_DATABASE_URL: setting(settings, 'TEST_DATABASE_URL'),
    LOG_LEVEL: 'info',
    PORT: String(port),
    BETTER_AUTH_URL: 'http://localhost:5173',
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
    GOOGLE_CLIENT_ID: 'verify-packages',
    GOOGLE_CLIENT_SECRET: 'verify-packages',
    AUTH_ALLOWED_DOMAINS: 'example.com',
    S3_ENDPOINT: setting(settings, 'S3_ENDPOINT'),
    S3_REGION: setting(settings, 'S3_REGION'),
    S3_BUCKET: setting(settings, 'S3_TEST_BUCKET'),
    S3_ACCESS_KEY_ID: setting(settings, 'S3_ACCESS_KEY_ID'),
    S3_SECRET_ACCESS_KEY: setting(settings, 'S3_SECRET_ACCESS_KEY'),
    S3_FORCE_PATH_STYLE: setting(settings, 'S3_FORCE_PATH_STYLE'),
    DESK_ADDRESS: desk,
    DESK_TOKEN,
  }
}

/** Starts the registry that stands in for npm, and answers with the `.npmrc` that points the packages' scope at it. `cleanUp` stops it. */
async function startRegistry(scratch: string, packed: readonly Packed[]): Promise<string> {
  const port = await freePort()
  const files = packed.flatMap(({ folder, tarball }) => [join(folder, 'package.json'), tarball])
  const registry = start([join(REPOSITORY, 'verify-packages-registry.ts'), String(port), ...files], { cwd: scratch, env: toolEnvironment() })
  await waitFor('The stand-in registry', registry, () => answers(`http://127.0.0.1:${port}/`))

  return `${[...new Set(packed.map(({ name }) => name.split('/')[0]))].map((scope) => `${scope}:registry=http://127.0.0.1:${port}/`).join('\n')}\n`
}

/** Every version this repository names, so the app shares one copy of `zod`, `drizzle-orm` and React with the packages. */
function repositoryVersions(): Readonly<Record<string, string>> {
  return Object.assign({}, ...['.', 'apps/literad', ...PACKAGES].map((folder) => readManifest(join(REPOSITORY, folder))).flatMap((manifest) => [manifest.devDependencies, manifest.dependencies]))
}

/** Reads an `npm install` name: one of the packed packages, a package at the version it names, which must be this repository's, or a package at this repository's version. */
function versionReader(packed: readonly Packed[]): (name: string) => readonly [string, string] {
  const versions = repositoryVersions()

  return (argument) => {
    const [, pinned, exact] = /^(@?[^@]+)@(\d[^/]*)$/u.exec(argument) ?? []

    if (pinned !== undefined && exact !== undefined) {
      check(versions[pinned]?.replace(/^\^/u, '') === exact, `A README installs ${pinned} ${exact}, and this repository has ${versions[pinned]}.`)

      return [pinned, exact]
    }

    const own = packed.find(({ name }) => name === argument)
    const version = own === undefined ? versions[argument] : readManifest(own.folder).version
    check(version !== undefined, `A README installs ${argument}, which is neither a packed package nor in a package.json here.`)

    return [argument, version]
  }
}

/** Every setting this script writes is one the README's table explains. */
function checkSettingsDocumented(readme: string, environment: Readonly<Record<string, string>>): void {
  const missing = Object.keys(environment).filter((name) => !readme.includes(`\`${name}\``))

  check(missing.length === 0, `The server README does not explain ${missing.join(', ')}.`)
}

async function verify(scratch: string, settings: Environment, database: ScratchDatabase): Promise<void> {
  const packed = PACKAGES.map((source) => buildAndPack(source, scratch))
  const [server, web] = packed
  check(server !== undefined && web !== undefined, 'Both packages must be packed.')
  packed.forEach(checkPacked)
  packed.forEach(checkImportsDeclared)
  const fork = buildAndPack(FORK, scratch)
  checkForkPacked(fork)
  checkFonts(web)
  checkMigrationsPacked(server)
  checkAppClassesAreNew(web)

  const port = await freePort()
  const environment = appSettings(settings, database, port, await startDesk())
  checkSettingsDocumented(server.readme, environment)
  const { setUp, table, extension, provider } = splitReadme(server.readme)
  const webSteps = splitWebReadme(web.readme)
  const files = substitute({ ...readmeFiles(setUp), ...readmeFiles(webSteps.setUp) }, [portSubstitution(port)])
  const npmrc = await startRegistry(scratch, [...packed, fork])
  checkAlias(scratch, server, fork, { ...readmeFiles(setUp), '.npmrc': npmrc })
  const readVersion = versionReader([...packed, fork])
  const withManifest = (app: AppFiles, installs: Installs): AppFiles => ({ ...app, 'package.json': withInstalls(app['package.json'] ?? '', installs, readVersion) })

  const app: App = { folder: join(scratch, 'app'), server, fork, env: toolEnvironment(), database, origin: `http://127.0.0.1:${port}`, readme: server.readme }
  // Nothing listens on port 1, so whatever reads `.env` last fails.
  writeApp(app.folder, { '.npmrc': npmrc, '.env': environmentFile({ DATABASE_URL: 'postgres://localhost:1/wrong' }), '.env.local': environmentFile(environment) })
  const installs = readmeInstalls(`${setUp}\n${webSteps.setUp}`)
  writeApp(app.folder, withManifest(files, installs))
  await checkReadmeApp(app)

  const added = readmeInstalls(`${table}\n${extension}\n${provider}`)
  writeApp(app.folder, {
    ...withManifest(substitute(files, [...tableSubstitutions(table), ...extensionSubstitutions(extension), ...providerSubstitutions(provider), ...VEHICLE_SUBSTITUTIONS, ...componentSubstitutions(webSteps)]), {
      dependencies: [...installs.dependencies, ...added.dependencies],
      devDependencies: [...installs.devDependencies, ...added.devDependencies],
    }),
    ...readmeFiles(table),
    ...readmeFiles(extension),
    ...readmeFiles(provider),
    ...readmeFiles(webSteps.screen),
    ...readmeFiles(webSteps.panel),
    ...EXTRA_FILES,
  })
  install(app)
  report('the app typechecks with a table, a route, a tool, a provider, a type, a screen and a panel of its own')
  await checkCommands(app)
  await checkRunningApp(app)
}

async function main(): Promise<void> {
  const settings = readSettings()
  setting(settings, 'TEST_DATABASE_URL')
  // The real path, because Vite and Node resolve links and macOS links its temporary folder.
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'lumen-packages-')))
  const database = await createScratchDatabase('packages', settings)
  let cleaning: Promise<void> | undefined

  const cleanUp = () =>
    (cleaning ??= (async () => {
      await Promise.all(started.map(stop))
      await database.drop()

      if (process.env.KEEP_VERIFY_FOLDER === '1') {
        report(`kept ${scratch}`)
      } else {
        rmSync(scratch, { recursive: true, force: true })
      }
    })())

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void cleanUp().finally(() => process.exit(1)))
  }

  try {
    await verify(scratch, settings, database)
    report('verify-packages passed')
  } finally {
    await cleanUp()
  }
}

try {
  await main()
} catch (error: unknown) {
  if (!(error instanceof VerifyError)) {
    throw error
  }

  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
}
