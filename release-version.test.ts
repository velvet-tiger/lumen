import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MCP_SERVER_INFO } from './packages/server/src/mcp/mcpServer.ts'

/**
 * A release sets one version in several files (docs/releasing.md). These fail
 * when one is missed, before anything is published.
 */

const REPOSITORY = import.meta.dirname

interface Manifest {
  readonly version: string
  readonly dependencies: Readonly<Record<string, string>>
}

function readManifest(folder: string): Manifest {
  return JSON.parse(readFileSync(join(REPOSITORY, folder, 'package.json'), 'utf8'))
}

const { version } = readManifest('packages/server')

describe('the release version', () => {
  it('is the same in the web package and in the MCP server', () => {
    expect(readManifest('packages/web').version).toBe(version)
    expect(MCP_SERVER_INFO.version).toBe(version)
  })

  it('is the one the app in this repository asks for', () => {
    expect(readManifest('apps/literad').dependencies).toMatchObject({
      '@velvet-tiger/lumen-server': version,
      '@velvet-tiger/lumen-web': version,
    })
  })

  it('has a changelog entry, once it is not 0.0.0', () => {
    const changelog = readFileSync(join(REPOSITORY, 'packages/server/CHANGELOG.md'), 'utf8')
    const headings = [...changelog.matchAll(/^## (\S+)/gmu)].map(([, heading]) => heading)

    expect(headings).toContain(version === '0.0.0' ? 'Unreleased' : version)
  })
})
