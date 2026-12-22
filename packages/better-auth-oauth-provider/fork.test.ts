import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

const FORK = realpathSync(fileURLToPath(new URL('.', import.meta.url)))
const SERVER = join(FORK, '../server')

const manifestSchema = z.object({ version: z.string(), dependencies: z.record(z.string(), z.string()) })

function readManifest(folder: string) {
  return manifestSchema.parse(JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')))
}

const VERSION = readManifest(FORK).version
/** The fork's version is upstream's with two more digits. */
const UPSTREAM = VERSION.slice(0, -2)

function checkFork(folder: string): { readonly code: number | null; readonly output: string } {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(FORK, 'check-fork.ts')], { cwd: folder, encoding: 'utf8' })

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
    expect(checkFork(FORK)).toEqual({ code: 0, output: `@velvet-tiger/better-auth-oauth-provider@${VERSION} is @better-auth/oauth-provider@${UPSTREAM} plus lumen.patch, and nothing else.\n` })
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

  // A second copy would let cimd run upstream's code beside the server's.
  it.each(['@better-auth/oauth-provider', '@better-auth/oauth-provider/internal'])('is what the server and cimd load as %s', (specifier) => {
    const fromServer = createRequire(join(SERVER, 'package.json'))
    const fromCimd = createRequire(fromServer.resolve('@better-auth/cimd'))

    for (const load of [fromServer, fromCimd]) {
      expect(realpathSync(load.resolve(specifier)).startsWith(join(FORK, 'dist'))).toBe(true)
    }
  })
})
