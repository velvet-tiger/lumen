import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { readUpstreamVersion, UPSTREAM_NAME } from './upstream.ts'

const FORK = realpathSync(fileURLToPath(new URL('.', import.meta.url)))
const SERVER = join(FORK, '../server')

const manifestSchema = z.object({ version: z.string(), dependencies: z.record(z.string(), z.string()) })

function readManifest(folder: string) {
  return manifestSchema.parse(JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')))
}

const VERSION = readManifest(FORK).version
const UPSTREAM = readUpstreamVersion()
const UPSTREAM_REPOSITORY = { type: 'git', url: 'git+https://github.com/better-auth/better-auth.git', directory: 'packages/oauth-provider' }

function checkFork(folder: string, environment: Readonly<Record<string, string>> = {}): { readonly code: number | null; readonly output: string } {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(FORK, 'check-fork.ts')], { cwd: folder, encoding: 'utf8', env: { ...process.env, ...environment } })

  return { code: status, output: `${stdout}${stderr}` }
}

describe('check-fork', () => {
  let copy: string

  beforeEach(() => {
    copy = join(mkdtempSync(join(tmpdir(), 'lumen-fork-test-')), 'fork')
    cpSync(FORK, copy, { recursive: true })
  })

  afterEach(() => {
    rmSync(join(copy, '..'), { recursive: true, force: true })
  })

  it('finds this fork to be upstream plus the patch', () => {
    const { code, output } = checkFork(FORK)

    expect(output).toContain(`@velvet-tiger/better-auth-oauth-provider@${VERSION} is ${UPSTREAM_NAME}@${UPSTREAM} plus lumen.patch, and nothing else.\nThe tarball is sha512-`)
    expect(output).toContain('This has not been compared with npm.\n')
    expect(code).toBe(0)
  })

  // There `git apply` skips every file and exits 0, unless it is told not to look for the repository.
  it('gives the same answers when the temporary folder is inside a git repository', () => {
    const temporary = join(copy, '../repository/tmp')
    mkdirSync(temporary, { recursive: true })
    expect(spawnSync('git', ['init', '--quiet', '..'], { cwd: temporary }).status).toBe(0)

    expect(checkFork(copy, { TMPDIR: temporary }).code).toBe(0)

    rmSync(join(copy, 'dist'), { recursive: true })
    expect(spawnSync('tar', ['-xzf', `upstream/better-auth-oauth-provider-${UPSTREAM}.tgz`, '--strip-components', '1', 'package/dist'], { cwd: copy }).status).toBe(0)
    const unpatched = checkFork(copy, { TMPDIR: temporary })
    expect(unpatched.output).toContain('not upstream plus lumen.patch')
    expect(unpatched.code).toBe(1)
  })

  it('refuses a patch that changes nothing', () => {
    writeFileSync(join(copy, 'lumen.patch'), 'diff --git a/dist/client.mjs b/dist/client.mjs\nold mode 100644\nnew mode 100755\n')

    expect(checkFork(copy)).toEqual({ code: 1, output: 'git applied lumen.patch without an error, but changed nothing.\n' })
  })

  it.each<readonly [string, (folder: string) => void, string]>([
    ['a changed file in dist/', (folder) => appendFileSync(join(folder, 'dist/client.mjs'), '\n'), 'not upstream plus lumen.patch: client.mjs'],
    ['an added file in dist/', (folder) => writeFileSync(join(folder, 'dist/extra.mjs'), ''), 'has files upstream does not: extra.mjs'],
    ['a missing file in dist/', (folder) => rmSync(join(folder, 'dist/client.mjs')), 'It lacks: client.mjs'],
    ['another tarball', (folder) => appendFileSync(join(folder, `upstream/better-auth-oauth-provider-${UPSTREAM}.tgz`), 'x'), 'and README.md records sha512-'],
    ['a changed notice', (folder) => appendFileSync(join(folder, 'LICENSE.md'), 'x'), 'LICENSE.md is not upstream’s'],
  ])('refuses %s', (_what, change, problem) => {
    change(copy)

    const { code, output } = checkFork(copy)

    expect(output).toContain(problem)
    expect(code).toBe(1)
  })

  it.each([
    ['a dependency', { dependencies: { jose: '^6.2.3' } }, "differs from upstream's in: dependencies"],
    ['a field of its own', { scripts: { postinstall: 'node x.js' } }, 'must leave out: scripts'],
    ['upstream’s repository', { repository: UPSTREAM_REPOSITORY }, 'must name Lumen’s repository'],
    ['a version npm would take for upstream’s', { version: UPSTREAM }, 'followed by two digits from 01'],
    ['a prerelease version', { version: `${UPSTREAM}-lumen.1` }, 'followed by two digits from 01'],
  ])('refuses a manifest with %s changed', (_what, fields, problem) => {
    const path = join(copy, 'package.json')
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), ...fields }))

    const { code, output } = checkFork(copy)

    expect(output).toContain(problem)
    expect(code).toBe(1)
  })
})

describe('the fork in this repository', () => {
  const { dependencies } = readManifest(SERVER)

  it('is the version the server package names, on the same upstream version as the rest of Better Auth', () => {
    expect(dependencies['@better-auth/oauth-provider']).toBe(`npm:@velvet-tiger/better-auth-oauth-provider@${VERSION}`)

    for (const name of ['better-auth', '@better-auth/core', '@better-auth/api-key', '@better-auth/cimd']) {
      expect(dependencies[name], name).toBe(UPSTREAM)
    }
  })

  // npm takes a peer's newest version when nothing holds it, and then the plugins run on another copy than the server.
  it('is on the version the root package.json holds better-auth and its core to', () => {
    const { overrides } = z.object({ overrides: z.record(z.string(), z.string()) }).parse(JSON.parse(readFileSync(join(FORK, '../../package.json'), 'utf8')))

    expect(overrides).toMatchObject({ 'better-auth': UPSTREAM, '@better-auth/core': UPSTREAM })
  })

  // A second copy would let cimd run upstream's code beside the server's. The server's own start-up check is tested in betterAuthInstall.test.ts.
  it.each(['@better-auth/oauth-provider', '@better-auth/oauth-provider/internal'])('is what the server and cimd load as %s', (specifier) => {
    const fromServer = createRequire(join(SERVER, 'package.json'))
    const fromCimd = createRequire(fromServer.resolve('@better-auth/cimd'))

    for (const load of [fromServer, fromCimd]) {
      expect(realpathSync(load.resolve(specifier)).startsWith(join(FORK, 'dist'))).toBe(true)
    }
  })
})
