import { execFileSync, spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

import { createScratchDatabase } from './packages/server/src/testing/scratchDatabase.ts'
import type { ScratchDatabase } from './packages/server/src/testing/scratchDatabase.ts'
import { APP_ONLY_CLASS, APP_THEME_CLASS, appFiles } from './verify-packages-app.ts'

/**
 * Proves the packages work installed from a tarball, outside this repository.
 *
 * Inside it they always work, and that proves nothing: npm links each package
 * to its folder, and everything here asks for the source and not `dist/`.
 *
 * It builds and packs both packages, checks what is in them, installs them
 * into a new app in a temporary folder, and runs that app: its typecheck, the
 * `lumen` command, its build, its server, its worker and the Vite dev server.
 *
 * Needs the Postgres and object store `make up` starts. It makes a database of
 * its own and drops it, and stops only what it started. Set
 * KEEP_VERIFY_FOLDER=1 to keep the app and the tarballs.
 */

const REPOSITORY = fileURLToPath(new URL('.', import.meta.url))
const PACKAGES = ['packages/server', 'packages/web'] as const
const START_TIMEOUT_MS = 120_000
const STOP_TIMEOUT_MS = 15_000

/** Classes only core's screens use here, so they are in the CSS only if Tailwind scanned the installed package. */
const CORE_CLASSES = ['bg-surface-sunken', 'text-ink-faint', 'motion-pop'] as const

/** What a package may hold at its top level. */
const PACKED_ROOTS = new Set(['bin', 'dist', 'LICENSE', 'README.md', 'package.json'])

const NOT_FOR_RELEASE = [/\.test\./u, /fixture/iu, /(^|\/)design\//u, /_snapshot\.json$/u, /(^|\/)\.env/u, /\.map$/u, /(?<!\.d)\.tsx?$/u]

/** Text no published file may hold. */
const FORBIDDEN_TEXT: readonly (readonly [string, RegExp])[] = [
  ['an organisation that uses Lumen', /literad|nextrad|aurabox/iu],
  ['a path on this machine', new RegExp([homedir(), REPOSITORY, '/Users/[a-z]', '/home/[a-z]'].map((path) => path.replaceAll('.', '\\.')).join('|'), 'u')],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/u],
  ['a secret', /\b(?:AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{30,}|sk-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|GOCSPX-[A-Za-z0-9_-]{10,}|eyJ[A-Za-z0-9_-]{20,}\.eyJ)/u],
  ['a database address with a password', /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^\s/:@'"`$]+:[^\s/@'"`$]+@/iu],
]

/** A check that failed. Reported as a message rather than a stack. */
class VerifyError extends Error {
  override readonly name = 'VerifyError'
}

function report(message: string): void {
  process.stdout.write(`${message}\n`)
}

function check(passed: boolean, problem: string): asserts passed {
  if (!passed) {
    throw new VerifyError(problem)
  }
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

/** This process's environment without anything the app reads from its own `.env.local`, so that file is what is tested. */
function appEnvironment(owned: readonly string[]): Environment {
  check(!(process.env.NODE_OPTIONS ?? '').includes('lumen-source'), 'NODE_OPTIONS asks for lumen-source, so the app would not load dist/. Unset it.')

  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !owned.includes(name)))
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
}

/** A package.json of this repository, which npm has already read. */
function readManifest(folder: string): Manifest {
  return JSON.parse(readFileSync(join(REPOSITORY, folder, 'package.json'), 'utf8'))
}

type Packed = { readonly name: string; readonly tarball: string; readonly folder: string }

function buildAndPack(source: string, scratch: string): Packed {
  const { name, version } = readManifest(source)
  const env = process.env
  mustRun('npm', ['run', 'build', '--workspace', source], { cwd: REPOSITORY, env })
  mustRun('npm', ['pack', '--workspace', source, '--pack-destination', scratch], { cwd: REPOSITORY, env })

  const tarball = join(scratch, `${name.replace('@', '').replace('/', '-')}-${version}.tgz`)
  const unpacked = join(scratch, basename(source))
  mkdirSync(unpacked)
  execFileSync('tar', ['-xzf', tarball, '-C', unpacked])

  return { name, tarball, folder: join(unpacked, 'package') }
}

function checkPacked({ name, tarball, folder }: Packed): void {
  const files = filesUnder(folder)
  const bytes = files.reduce((total, file) => total + readFileSync(join(folder, file)).length, 0)
  const problems = files.flatMap((file) => {
    const text = readFileSync(join(folder, file), 'utf8')

    return [
      ...(PACKED_ROOTS.has(file.split('/')[0] ?? '') ? [] : [`${file} is not dist/, bin/, the licence, the README or package.json`]),
      ...NOT_FOR_RELEASE.filter((pattern) => pattern.test(file)).map((pattern) => `${file} matches ${pattern}`),
      ...FORBIDDEN_TEXT.filter(([, pattern]) => pattern.test(text)).map(([what]) => `${file} holds ${what}`),
    ]
  })

  check(problems.length === 0, `${name} packs files it must not:\n  ${problems.join('\n  ')}`)
  check(files.includes('README.md'), `${name} has no README.md.`)
  check(readFileSync(join(folder, 'LICENSE'), 'utf8') === readFileSync(join(REPOSITORY, 'LICENSE'), 'utf8'), `${name}'s LICENSE is not the repository's.`)
  report(`packed ${name}: ${files.length} files, ${readFileSync(tarball).length} bytes packed, ${bytes} bytes unpacked`)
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

/** The app's own classes prove nothing if core uses them too. */
function checkAppClassesAreNew(web: Packed): void {
  const text = filesUnder(join(web.folder, 'dist'))
    .filter((file) => file.endsWith('.js'))
    .map((file) => readFileSync(join(web.folder, 'dist', file), 'utf8'))
    .join('\n')

  for (const name of [APP_ONLY_CLASS, APP_THEME_CLASS]) {
    check(!text.includes(name), `Core uses ${name} now. Pick another class in verify-packages-app.ts.`)
  }

  for (const name of CORE_CLASSES) {
    check(text.includes(name), `Core no longer uses ${name}. Pick another class in verify-packages.ts.`)
  }
}

function writeApp(app: string, files: Readonly<Record<string, string>>): void {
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

type App = { readonly folder: string; readonly env: Environment; readonly database: ScratchDatabase }

function checkInstall({ folder, env }: App): void {
  const options = { cwd: folder, env }
  mustRun('npm', ['install', '--no-audit', '--no-fund'], options)
  check(!existsSync(join(folder, 'node_modules/vitest')), 'Installing the packages also installed Vitest.')
  report('installed the tarballs into a new app')

  for (const config of ['tsconfig.json', 'tsconfig.web.json']) {
    mustRun(join(folder, 'node_modules/.bin/tsc'), ['--project', config], options)
  }

  report('the app typechecks')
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

async function checkCommands({ folder, env, database }: App): Promise<void> {
  const options = { cwd: folder, env }
  const lumen = join(folder, 'node_modules/.bin/lumen')

  withoutDrizzleKit(folder, () => {
    const { code, output } = run(lumen, ['db-generate-instance'], options)
    check(code === 1 && output.includes('npm install --save-dev drizzle-kit'), `Without drizzle-kit, db-generate-instance exited ${code}.\n${output}`)
  })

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

  mustRun(lumen, ['invite', 'person@example.com'], options)
  check((await countRows(database, "invitation where email = 'person@example.com'")) === 1, 'invite wrote no invitation.')
  report('lumen db-generate-instance, migrate and seed work, each run twice, and so does invite')

  mustRun(process.execPath, ['--env-file=.env.local', 'src/server/checkMigrations.ts'], options)
  report('the testing entry works with no test runner installed')
}

async function checkRunningApp({ folder, env }: App): Promise<void> {
  const options = { cwd: folder, env }
  const vite = join(folder, 'node_modules/vite/bin/vite.js')
  mustRun(process.execPath, [vite, 'build'], options)

  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const server = start(['--env-file=.env.local', 'src/server/server.ts'], { cwd: folder, env: { ...env, PORT: String(port) } })
  await waitFor('The server', server, () => answers(`${origin}/healthz`))
  await checkServer(origin)
  report('the built server serves /healthz, the page and the CSS with core’s classes and the app’s')

  const devPort = await freePort()
  const devOrigin = `http://127.0.0.1:${devPort}`
  const dev = start([vite, '--host', '127.0.0.1', '--port', String(devPort), '--strictPort'], { cwd: folder, env: { ...env, API_PORT: String(port) } })
  await waitFor('The Vite dev server', dev, () => answers(devOrigin))
  await checkDevServer(devOrigin)
  await stop(dev)
  report('the Vite dev server serves the same, and the package from node_modules')

  const worker = start(['--env-file=.env.local', 'src/server/worker.ts'], options)
  await waitFor('The worker', worker, () => Promise.resolve(worker.output().includes('worker started')))
  check((await stop(worker)) === 0, `The worker did not stop cleanly.\n${worker.output()}`)
  check((await stop(server)) === 0, `The server did not stop cleanly.\n${server.output()}`)
  report('the worker starts, and both stop cleanly')
}

/** The app's settings: this checkout's containers, a database of its own, and made-up sign-in values. */
function appSettings(settings: Environment, database: ScratchDatabase): Readonly<Record<string, string>> {
  return {
    DATABASE_URL: database.url,
    TEST_DATABASE_URL: setting(settings, 'TEST_DATABASE_URL'),
    LOG_LEVEL: 'info',
    PORT: '3000',
    BETTER_AUTH_URL: 'http://localhost:5173',
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
    GOOGLE_CLIENT_ID: 'verify-packages',
    GOOGLE_CLIENT_SECRET: 'verify-packages',
    AUTH_ALLOWED_DOMAINS: 'example.com',
    SECRET_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    S3_ENDPOINT: setting(settings, 'S3_ENDPOINT'),
    S3_REGION: setting(settings, 'S3_REGION'),
    S3_BUCKET: setting(settings, 'S3_TEST_BUCKET'),
    S3_ACCESS_KEY_ID: setting(settings, 'S3_ACCESS_KEY_ID'),
    S3_SECRET_ACCESS_KEY: setting(settings, 'S3_SECRET_ACCESS_KEY'),
    S3_FORCE_PATH_STYLE: setting(settings, 'S3_FORCE_PATH_STYLE'),
  }
}

/** Every version this repository names, so the app shares one copy of `zod`, `drizzle-orm` and React with the packages. */
function repositoryVersions(): Readonly<Record<string, string>> {
  return Object.assign({}, ...['.', 'apps/literad', ...PACKAGES].map(readManifest).flatMap((manifest) => [manifest.devDependencies, manifest.dependencies]))
}

async function verify(scratch: string, settings: Environment, database: ScratchDatabase): Promise<void> {
  const packed = PACKAGES.map((source) => buildAndPack(source, scratch))
  const [server, web] = packed
  check(server !== undefined && web !== undefined, 'Both packages must be packed.')
  packed.forEach(checkPacked)
  checkFonts(web)
  checkMigrationsPacked(server)
  checkAppClassesAreNew(web)

  const folder = join(scratch, 'app')
  const environment = appSettings(settings, database)
  writeApp(folder, appFiles({ packages: Object.fromEntries(packed.map(({ name, tarball }) => [name, `file:${tarball}`])), versions: repositoryVersions(), environment }))

  const app: App = { folder, env: appEnvironment([...Object.keys(environment), 'BOOTSTRAP_ADMIN_EMAIL', 'API_PORT', 'WEB_PORT']), database }
  checkInstall(app)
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
