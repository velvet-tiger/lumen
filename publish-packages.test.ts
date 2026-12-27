import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { planStep, PublishError, readPublishedIntegrity, readRelease, RELEASE_ORDER } from './publish-packages.ts'

const [FORK, SERVER, WEB] = RELEASE_ORDER
const REPOSITORY = import.meta.dirname

let folder: string

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'lumen-publish-')))
})

afterEach(() => {
  rmSync(folder, { recursive: true, force: true })
})

function pack(file: string, name: string, version = '1.2.3'): void {
  mkdirSync(join(folder, 'package'), { recursive: true })
  writeFileSync(join(folder, 'package/package.json'), JSON.stringify({ name, version }))
  expect(spawnSync('tar', ['-czf', file, 'package'], { cwd: folder }).status).toBe(0)
}

describe('readRelease', () => {
  it('answers with the fork, then the server, then the web package', () => {
    pack('a.tgz', WEB)
    pack('b.tgz', SERVER)
    pack('c.tgz', FORK, '1.7.2801')

    const release = readRelease(folder)

    expect(release.map(({ name, version }) => `${name}@${version}`)).toEqual([`${FORK}@1.7.2801`, `${SERVER}@1.2.3`, `${WEB}@1.2.3`])
    expect(release[0]?.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/u)
  })

  it.each([
    ['one missing', [FORK, SERVER]],
    ['another package', [FORK, SERVER, WEB, 'other']],
    ['two of one', [FORK, SERVER, SERVER]],
    ['nothing', []],
  ])('refuses a folder with %s', (_what, names) => {
    names.forEach((name, index) => pack(`${index}.tgz`, name))

    expect(() => readRelease(folder)).toThrow(PublishError)
  })
})

describe('readPublishedIntegrity', () => {
  it('reads the sha512, and nothing for a version npm does not have', () => {
    expect(readPublishedIntegrity(200, '{"dist":{"integrity":"sha512-a"}}', 'x@1')).toBe('sha512-a')
    expect(readPublishedIntegrity(404, '"version not found: 1"', 'x@1')).toBeUndefined()
  })

  it.each([
    [500, ''],
    [403, '{}'],
    [200, '<html>'],
    [200, 'null'],
    [200, '{}'],
    [200, '{"dist":{}}'],
  ])('never takes the answer %i %j for "not published"', (status, body) => {
    expect(() => readPublishedIntegrity(status, body, 'x@1')).toThrow(PublishError)
  })
})

describe('planStep', () => {
  const tarball = { name: SERVER, version: '1.2.3', path: 'a.tgz', integrity: 'sha512-a' }

  it('publishes only a version npm does not have', () => {
    expect(planStep(tarball, undefined).action).toBe('publish')
    expect(planStep(tarball, 'sha512-a').action).toBe('skip')
    expect(planStep(tarball, 'sha512-b').action).toBe('skip-different')
  })
})

// npm refuses the provenance of a package whose repository is not the one the workflow ran in.
describe('the packages', () => {
  it.each(['better-auth-oauth-provider', 'server', 'web'])('packages/%s names the repository it is published from', (name) => {
    expect(JSON.parse(readFileSync(join(REPOSITORY, 'packages', name, 'package.json'), 'utf8'))).toMatchObject({
      repository: { type: 'git', url: 'git+https://github.com/velvet-tiger/lumen.git', directory: `packages/${name}` },
    })
  })
})
