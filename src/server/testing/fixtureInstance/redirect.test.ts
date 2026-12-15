import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { describe, expect, it } from 'vitest'

import { serverInstanceContract } from '../../../instance/server/instance.ts'
import { serverInstance } from '../../../instance/server/settings.ts'
import { FIXTURE_INSTANCE_NODE_ARGUMENTS } from './nodeArguments.ts'
import { fixtureInstancePath } from './redirect.ts'

/**
 * Proves the redirect is on. Most core tests take their expected values from
 * the instance, so a redirect that silently stopped would load the adopter's
 * instance and still pass. These assert facts only the fixture has.
 */

const INSTANCE_DIRECTORY = fileURLToPath(new URL('../../../instance/server/', import.meta.url))
const FIXTURE_DIRECTORY = fileURLToPath(new URL('./', import.meta.url))

describe('fixtureInstancePath', () => {
  it('sends each of the three instance contract files to its fixture', () => {
    for (const file of ['settings.ts', 'recordTypes.ts', 'sections.ts']) {
      expect(fixtureInstancePath(join(INSTANCE_DIRECTORY, file)), file).toBe(join(FIXTURE_DIRECTORY, file))
    }
  })

  it('leaves every other file alone, including instance.ts and a path that does not exist', () => {
    expect(fixtureInstancePath(join(INSTANCE_DIRECTORY, 'instance.ts'))).toBeUndefined()
    expect(fixtureInstancePath(join(FIXTURE_DIRECTORY, 'settings.ts'))).toBeUndefined()
    expect(fixtureInstancePath(join(INSTANCE_DIRECTORY, 'no-such-file.ts'))).toBeUndefined()
  })

  it('leaves a virtual id, a relative id and a path that runs through a file alone, without throwing', () => {
    expect(fixtureInstancePath('\0virtual:settings.ts')).toBeUndefined()
    expect(fixtureInstancePath('settings.ts')).toBeUndefined()
    expect(fixtureInstancePath(join(INSTANCE_DIRECTORY, 'settings.ts', 'settings.ts'))).toBeUndefined()
  })

  it('finds an instance file reached through a symbolic link', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'lumen-fixture-'))

    try {
      const link = join(scratch, 'instance')
      symlinkSync(INSTANCE_DIRECTORY, link, 'dir')

      expect(fixtureInstancePath(join(link, 'settings.ts'))).toBe(join(FIXTURE_DIRECTORY, 'settings.ts'))
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})

describe('the server test project', () => {
  it('reads the fixture instance through the real instance paths', () => {
    expect(serverInstance.seedWorkspaces[0]?.slug).toBe('head-office')
    expect(serverInstanceContract.settings).toBe(serverInstance)
    expect(serverInstanceContract.sections.landingSection).toBe('suppliers')
  })
})

describe('a command a test spawns with FIXTURE_INSTANCE_NODE_ARGUMENTS', () => {
  it('reads the fixture instance too', async () => {
    const instanceUrl = pathToFileURL(join(INSTANCE_DIRECTORY, 'instance.ts')).href
    const program = `const { serverInstanceContract: c } = await import(${JSON.stringify(instanceUrl)}); console.log(c.settings.seedWorkspaces[0].slug, c.sections.landingSection)`

    const result = await new Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [...FIXTURE_INSTANCE_NODE_ARGUMENTS, '--input-type=module', '--eval', program], { env: {} })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
      child.on('error', reject)
      child.on('close', (code) => resolve({ code, stdout, stderr }))
    })

    expect(result).toEqual({ code: 0, stdout: 'head-office suppliers\n', stderr: '' })
  })
})
