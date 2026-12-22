import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { checkBetterAuthInstall } from './betterAuthInstall.ts'

/** Made-up installs on disk, laid out as npm does. The real one is checked first, and `make verify-packages` checks ones npm made. */

const FORK = '@example/fork'
const SERVER = 'node_modules/server'
const FIX = `npm install --save-exact better-auth@1.0.0 @better-auth/core@1.0.0 @better-auth/oauth-provider@npm:${FORK}@1.0.1`
const PEERS = { 'better-auth': '^1.0.0', '@better-auth/core': '^1.0.0' }

let app: string

beforeEach(() => {
  app = realpathSync(mkdtempSync(join(tmpdir(), 'lumen-install-')))
  add(SERVER, 'server', { dependencies: { 'better-auth': '1.0.0', '@better-auth/core': '1.0.0', '@better-auth/oauth-provider': `npm:${FORK}@1.0.1` } })
  add('node_modules/better-auth', 'better-auth', { dependencies: { '@better-auth/core': '1.0.0' } })
  add('node_modules/@better-auth/core', '@better-auth/core')
  add('node_modules/@better-auth/oauth-provider', FORK, { peerDependencies: PEERS })
  add('node_modules/@better-auth/cimd', '@better-auth/cimd', { peerDependencies: { ...PEERS, '@better-auth/oauth-provider': '^1.0.0' } })
  add('node_modules/@better-auth/api-key', '@better-auth/api-key', { peerDependencies: PEERS })
})

afterEach(() => {
  rmSync(app, { recursive: true, force: true })
})

/** A package that exports its main file only, as Better Auth's do. */
function add(folder: string, name: string, fields: object = {}): void {
  const dist = join(app, folder, 'dist')
  mkdirSync(dist, { recursive: true })
  writeFileSync(join(app, folder, 'package.json'), JSON.stringify({ name, exports: { '.': { default: './dist/index.mjs' } }, ...fields }))
  writeFileSync(join(dist, 'index.mjs'), '')
}

function problem(): string {
  try {
    checkBetterAuthInstall(join(app, SERVER, 'dist/index.mjs'))
  } catch (error: unknown) {
    return error instanceof Error ? `${error.name}: ${error.message}` : 'not an error'
  }

  return 'none'
}

describe('checkBetterAuthInstall', () => {
  it('accepts this repository', () => {
    expect(() => checkBetterAuthInstall()).not.toThrow()
  })

  it('accepts one copy of each', () => {
    expect(problem()).toBe('none')
  })

  it.each([
    ['better-auth', '@better-auth/oauth-provider'],
    ['@better-auth/core', 'better-auth'],
  ])('refuses a second %s in the server, naming both folders and the fix', (name, loader) => {
    add(`${SERVER}/node_modules/${name}`, name)

    expect(problem()).toBe(
      `BetterAuthInstallError: There must be one copy of ${name}. The server loads ${join(app, SERVER, 'node_modules', name)}, and ${loader} loads ${join(app, 'node_modules', name)}. Run this in your app, and remove any other version of it: ${FIX}`,
    )
  })

  it.each([
    ['@better-auth/oauth-provider', 'better-auth'],
    ['@better-auth/oauth-provider', '@better-auth/core'],
    ['@better-auth/cimd', 'better-auth'],
    ['@better-auth/cimd', '@better-auth/core'],
    ['@better-auth/cimd', '@better-auth/oauth-provider'],
    ['@better-auth/api-key', 'better-auth'],
    ['@better-auth/api-key', '@better-auth/core'],
    ['@better-auth/api-key', '@better-auth/oauth-provider'],
  ])('refuses %s with its own %s', (loader, name) => {
    add(`node_modules/${loader}/node_modules/${name}`, name)

    expect(problem()).toContain(`There must be one copy of ${name}. The server loads ${join(app, 'node_modules', name)}, and ${loader} loads ${join(app, 'node_modules', loader, 'node_modules', name)}.`)
  })

  it('refuses the original OAuth provider', () => {
    add('node_modules/@better-auth/oauth-provider', '@better-auth/oauth-provider', { peerDependencies: PEERS })

    expect(problem()).toContain(`@better-auth/oauth-provider must be ${FORK}, but`)
    expect(problem()).toContain(`loads @better-auth/oauth-provider from ${join(app, 'node_modules/@better-auth/oauth-provider')}. Run this`)
  })

  it('refuses a missing package', () => {
    rmSync(join(app, 'node_modules/@better-auth/cimd'), { recursive: true })

    expect(problem()).toContain('cannot find @better-auth/cimd. Reinstall')
  })

  it('accepts an api-key that cannot see the OAuth provider, which it never asks for', () => {
    for (const name of ['@better-auth/oauth-provider', '@better-auth/cimd']) {
      rmSync(join(app, 'node_modules', name), { recursive: true })
    }
    add(`${SERVER}/node_modules/@better-auth/oauth-provider`, FORK, { peerDependencies: PEERS })
    add(`${SERVER}/node_modules/@better-auth/cimd`, '@better-auth/cimd', { peerDependencies: PEERS })

    expect(problem()).toBe('none')
  })
})
