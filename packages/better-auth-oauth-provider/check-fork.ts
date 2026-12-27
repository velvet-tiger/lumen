import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

/**
 * Proves that the fork in the working folder is the upstream package plus
 * `lumen.patch`, and nothing else. It needs no network.
 *
 * It checks the npm tarball in `upstream/` against the sha512 the README
 * records, unpacks it, applies the patch, and compares every file. It cannot
 * know that npm serves that sha512, and says so. `make verify-packages` asks.
 */

/** A difference from upstream. Reported as a message rather than a stack. */
class ForkError extends Error {
  override readonly name = 'ForkError'
}

function check(passed: boolean, problem: string): asserts passed {
  if (!passed) {
    throw new ForkError(problem)
  }
}

/** What the fork's package.json says for itself. Every other field must equal upstream's. */
const OWN_FIELDS = ['name', 'version', 'private', 'description', 'repository'] as const
/** Upstream's fields the fork leaves out. They point at upstream's site, or serve its build. */
const DROPPED_FIELDS = ['homepage', 'keywords', 'scripts', 'devDependencies'] as const

type Manifest = Readonly<Record<string, unknown>>

function readManifest(folder: string): Manifest {
  return JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
}

function run(command: string, args: readonly string[], cwd: string, environment: Readonly<Record<string, string>> = {}): void {
  const { status, stderr, error } = spawnSync(command, args, { cwd, encoding: 'utf8', env: { ...process.env, ...environment } })
  check(error === undefined, `Could not run ${command}: ${error?.message}`)
  check(status === 0, `${command} ${args.join(' ')} exited ${status}.\n${stderr}`)
}

function filesUnder(folder: string): readonly string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1))
    .sort()
}

/** One hash over every file's name and bytes. */
function contentsOf(folder: string): string {
  return filesUnder(folder)
    .reduce((hash, file) => hash.update(`${file}\0`).update(readFileSync(join(folder, file))), createHash('sha512'))
    .digest('hex')
}

/** The one tarball in `upstream/`, once its sha512 is the one in the README. */
function checkedTarball(fork: string): { readonly tarball: string; readonly integrity: string } {
  const [name, ...others] = readdirSync(join(fork, 'upstream'))
  check(name !== undefined && others.length === 0, 'upstream/ must hold one file, the upstream tarball.')
  const [recorded, ...more] = readFileSync(join(fork, 'README.md'), 'utf8').match(/sha512-[A-Za-z0-9+/]{86}==/gu) ?? []
  check(recorded !== undefined && more.length === 0, 'README.md must record one sha512, the upstream tarball’s.')

  const tarball = join(fork, 'upstream', name)
  const actual = `sha512-${createHash('sha512').update(readFileSync(tarball)).digest('base64')}`
  check(actual === recorded, `upstream/${name} is ${actual}, and README.md records ${recorded}.`)

  return { tarball, integrity: actual }
}

function checkDist(fork: string, patched: string): void {
  const actual = filesUnder(join(fork, 'dist'))
  const wanted = filesUnder(join(patched, 'dist'))
  const extra = actual.filter((file) => !wanted.includes(file))
  const missing = wanted.filter((file) => !actual.includes(file))
  check(extra.length === 0 && missing.length === 0, `dist/ has files upstream does not: ${extra.join(', ') || 'none'}. It lacks: ${missing.join(', ') || 'none'}.`)

  const changed = wanted.filter((file) => !readFileSync(join(fork, 'dist', file)).equals(readFileSync(join(patched, 'dist', file))))
  check(changed.length === 0, `These files in dist/ are not upstream plus lumen.patch: ${changed.join(', ')}.`)
}

function checkManifest(own: Manifest, upstream: Manifest): void {
  const ignored: ReadonlySet<string> = new Set([...OWN_FIELDS, ...DROPPED_FIELDS])
  const fields = new Set([...Object.keys(own), ...Object.keys(upstream)])
  const changed = [...fields].filter((field) => !ignored.has(field) && !isDeepStrictEqual(own[field], upstream[field]))
  check(changed.length === 0, `package.json differs from upstream's in: ${changed.join(', ')}.`)
  const kept = DROPPED_FIELDS.filter((field) => field in own)
  check(kept.length === 0, `package.json must leave out: ${kept.join(', ')}.`)

  // npm refuses to publish when this is not the repository the workflow runs in.
  check(!isDeepStrictEqual(own.repository, upstream.repository), 'package.json must name Lumen’s repository, not upstream’s.')

  const base = String(upstream.version)
  const version = String(own.version)
  check(/^\d+\.\d+\.\d+$/u.test(base), `Upstream's version ${base} is not a plain release, so the fork's scheme has no version for it.`)
  const release = version.startsWith(base) ? version.slice(base.length) : ''
  check(/^\d\d$/u.test(release) && release !== '00', `The version must be ${base} followed by two digits from 01, not ${version}.`)
}

function checkFork(fork: string): string {
  const { tarball, integrity } = checkedTarball(fork)
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'lumen-fork-')))

  try {
    run('tar', ['-xzf', tarball, '-C', scratch], fork)
    const upstream = join(scratch, 'package')
    const before = contentsOf(join(upstream, 'dist'))
    // Inside another repository, `git apply` skips every file and exits 0. The ceiling hides one above the scratch folder.
    run('git', ['apply', '-p1', join(fork, 'lumen.patch')], upstream, { GIT_CEILING_DIRECTORIES: scratch })
    check(contentsOf(join(upstream, 'dist')) !== before, 'git applied lumen.patch without an error, but changed nothing.')
    checkDist(fork, upstream)
    check(readFileSync(join(fork, 'LICENSE.md')).equals(readFileSync(join(upstream, 'LICENSE.md'))), 'LICENSE.md is not upstream’s.')
    const own = readManifest(fork)
    const original = readManifest(upstream)
    checkManifest(own, original)

    return `${own.name}@${own.version} is ${original.name}@${original.version} plus lumen.patch, and nothing else.\nThe tarball is ${integrity}. This has not been compared with npm.`
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

try {
  process.stdout.write(`${checkFork(process.cwd())}\n`)
} catch (error: unknown) {
  if (!(error instanceof ForkError)) {
    throw error
  }

  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
}
