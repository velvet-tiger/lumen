import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * Publishes tarballs that are already packed and tested:
 * `node publish-packages.ts <folder> [--dry-run]`. It never packs, because a
 * new build has been tested by nothing. `.github/workflows/publish.yml` runs
 * it, and signs in to npm.
 *
 * Safe to run again: it skips each version npm already has. It uses Node alone,
 * so the job that can publish installs no dependencies.
 */

const REGISTRY = 'https://registry.npmjs.org'
const TIMEOUT_MS = 30_000

/** In the order they are published. The server cannot be installed before the fork it names is on npm. */
export const RELEASE_ORDER = ['@velvet-tiger/better-auth-oauth-provider', '@velvet-tiger/lumen-server', '@velvet-tiger/lumen-web'] as const

/** A release that must not go on. Reported as a message rather than a stack. */
export class PublishError extends Error {
  override readonly name = 'PublishError'
}

export type Tarball = { readonly name: string; readonly version: string; readonly path: string; readonly integrity: string }

export type Step = { readonly tarball: Tarball; readonly action: 'publish' | 'skip' | 'skip-different' }

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseObject(text: string, what: string): Readonly<Record<string, unknown>> {
  let value: unknown

  try {
    value = JSON.parse(text)
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }

    throw new PublishError(`${what} is not JSON.`, { cause: error })
  }

  if (!isObject(value)) {
    throw new PublishError(`${what} is not a JSON object.`)
  }

  return value
}

function readTarball(path: string): Tarball {
  const { name, version } = parseObject(execFileSync('tar', ['-xzOf', path, 'package/package.json'], { encoding: 'utf8' }), `The package.json in ${path}`)

  if (typeof name !== 'string' || typeof version !== 'string') {
    throw new PublishError(`The package.json in ${path} has no name or version.`)
  }

  return { name, version, path, integrity: `sha512-${createHash('sha512').update(readFileSync(path)).digest('base64')}` }
}

/** The release's tarballs in `folder`, in the order to publish them. Refuses a folder that holds anything but one of each. */
export function readRelease(folder: string): readonly Tarball[] {
  const tarballs = readdirSync(folder)
    .filter((file) => file.endsWith('.tgz'))
    .map((file) => readTarball(join(folder, file)))
  const release = RELEASE_ORDER.flatMap((name) => tarballs.filter((tarball) => tarball.name === name))

  if (tarballs.length !== RELEASE_ORDER.length || new Set(release.map(({ name }) => name)).size !== RELEASE_ORDER.length) {
    throw new PublishError(`${folder} must hold one tarball each of ${RELEASE_ORDER.join(', ')}. It holds ${tarballs.map(({ name, version }) => `${name}@${version}`).join(', ') || 'none'}.`)
  }

  return release
}

/**
 * The sha512 npm has for one version, from its answer about that version, or
 * undefined when npm does not have it. Any other answer is refused, and never
 * read as "not published". Pure.
 */
export function readPublishedIntegrity(status: number, body: string, release: string): string | undefined {
  if (status === 404) {
    return undefined
  }

  if (status !== 200) {
    throw new PublishError(`npm answered ${status} about ${release}.`)
  }

  const { dist } = parseObject(body, `npm's answer about ${release}`)

  if (!isObject(dist) || typeof dist.integrity !== 'string') {
    throw new PublishError(`npm's answer about ${release} has no integrity.`)
  }

  return dist.integrity
}

async function fetchPublishedIntegrity({ name, version }: Tarball): Promise<string | undefined> {
  const release = `${name}@${version}`

  try {
    const response = await fetch(`${REGISTRY}/${name.replace('/', '%2f')}/${version}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })

    return readPublishedIntegrity(response.status, await response.text(), release)
  } catch (error: unknown) {
    // `fetch` rejects with a TypeError when it cannot connect, and with the signal's DOMException when time runs out.
    if (error instanceof TypeError || error instanceof DOMException) {
      throw new PublishError(`Could not ask npm about ${release}: ${error.message}`, { cause: error })
    }

    throw error
  }
}

/** What to do with a tarball, given the sha512 npm has for its version. Pure. */
export function planStep(tarball: Tarball, published: string | undefined): Step {
  if (published === undefined) {
    return { tarball, action: 'publish' }
  }

  return { tarball, action: published === tarball.integrity ? 'skip' : 'skip-different' }
}

function publish({ name, version, path }: Tarball, dryRun: boolean): void {
  const { status, error } = spawnSync('npm', ['publish', path, '--access', 'public', '--registry', REGISTRY, ...(dryRun ? ['--dry-run'] : [])], { stdio: 'inherit' })

  if (error !== undefined || status !== 0) {
    throw new PublishError(`npm publish of ${name}@${version} failed: ${error?.message ?? `exit ${status}`}. Nothing after it was published. Running this again skips what npm already has.`)
  }
}

function report({ tarball: { name, version }, action }: Step, dryRun: boolean): void {
  const release = `${name}@${version}`
  const messages: Readonly<Record<Step['action'], string>> = {
    publish: `${dryRun ? 'would publish' : 'publishing'} ${release}`,
    skip: `skipping ${release}: npm already has this file`,
    // GitHub shows a line that starts with `::warning::` on the run's page.
    'skip-different': `::warning::Skipping ${release}: npm has this version with other contents. Give the package a new version to release what changed.`,
  }

  process.stdout.write(`${messages[action]}\n`)
}

async function main(args: readonly string[]): Promise<void> {
  const [folder, option, ...others] = args

  if (folder === undefined || folder.startsWith('--') || (option !== undefined && option !== '--dry-run') || others.length > 0) {
    throw new PublishError('Usage: node publish-packages.ts <folder> [--dry-run]')
  }

  const dryRun = option === '--dry-run'
  // Every answer comes before the first publish, so an unreachable registry leaves nothing half done.
  const release = readRelease(resolve(folder))
  const steps = await Promise.all(release.map(async (tarball) => planStep(tarball, await fetchPublishedIntegrity(tarball))))

  for (const step of steps) {
    report(step, dryRun)

    if (step.action === 'publish') {
      publish(step.tarball, dryRun)
    }
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2))
  } catch (error: unknown) {
    if (!(error instanceof PublishError)) {
      throw error
    }

    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  }
}
