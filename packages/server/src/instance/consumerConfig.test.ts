import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ConsumerConfigError, findManifest, parseConsumerConfig, readConsumerConfig } from './consumerConfig.ts'

const MANIFEST = '/apps/acme/package.json'

function parse(manifest: unknown) {
  return parseConsumerConfig(MANIFEST, JSON.stringify(manifest))
}

describe('parseConsumerConfig', () => {
  it('resolves both paths against the folder of package.json', () => {
    expect(parse({ name: 'acme', lumen: { instance: './src/instance.ts', schema: './src/schema.ts' } })).toEqual({
      folder: '/apps/acme',
      instancePath: '/apps/acme/src/instance.ts',
      schemaPath: '/apps/acme/src/schema.ts',
    })
  })

  it('takes a config with no schema', () => {
    expect(parse({ lumen: { instance: './instance.ts' } }).schemaPath).toBeNull()
  })

  it.each([
    ['no lumen key', { name: 'acme' }, 'lumen is not set'],
    ['a lumen key that is text', { lumen: './instance.ts' }, 'lumen has the wrong type'],
    ['no instance', { lumen: {} }, 'lumen.instance is not set'],
    ['an empty instance', { lumen: { instance: ' ' } }, 'lumen.instance is empty'],
    ['an instance that is not text', { lumen: { instance: 1 } }, 'lumen.instance has the wrong type'],
    ['a schema that is not text', { lumen: { instance: './a.ts', schema: [] } }, 'lumen.schema has the wrong type'],
    ['an unknown key', { lumen: { instance: './a.ts', shcema: './b.ts' } }, 'shcema'],
    ['a list', [], 'is not a JSON object'],
  ])('refuses %s, and names the file and the key', (_case, manifest, problem) => {
    expect(() => parse(manifest)).toThrow(ConsumerConfigError)
    expect(() => parse(manifest)).toThrow(problem)
    expect(() => parse(manifest)).toThrow(MANIFEST)
  })

  it('refuses text that is not JSON', () => {
    expect(() => parseConsumerConfig(MANIFEST, '{')).toThrow(new ConsumerConfigError(`${MANIFEST} is not JSON.`))
  })
})

describe('readConsumerConfig', () => {
  let folder: string

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'lumen-config-'))
  })

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true })
  })

  it('finds the nearest package.json above a folder inside the app', async () => {
    await mkdir(join(folder, 'src'))
    await writeFile(join(folder, 'package.json'), JSON.stringify({ lumen: { instance: './instance.ts' } }))
    await writeFile(join(folder, 'instance.ts'), '')

    expect(findManifest(join(folder, 'src'))).toBe(join(folder, 'package.json'))
    expect(readConsumerConfig(join(folder, 'src'))).toEqual({ folder, instancePath: join(folder, 'instance.ts'), schemaPath: null })
  })

  it.each([
    ['instance', { instance: './gone.ts' }],
    ['schema', { instance: './instance.ts', schema: './gone.ts' }],
  ])('refuses a lumen.%s that names no file', async (key, lumen) => {
    await writeFile(join(folder, 'package.json'), JSON.stringify({ lumen }))
    await writeFile(join(folder, 'instance.ts'), '')

    expect(() => readConsumerConfig(folder)).toThrow(
      new ConsumerConfigError(`lumen.${key} in ${join(folder, 'package.json')} names a file that does not exist: ${join(folder, 'gone.ts')}.`),
    )
  })
})
