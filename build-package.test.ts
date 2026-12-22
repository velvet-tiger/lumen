import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SCRIPT = fileURLToPath(new URL('./build-package.ts', import.meta.url))

let folder: string

beforeEach(() => {
  // The real path, because the message names it and macOS links its temporary folder.
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'lumen-build-')))
  mkdirSync(join(folder, 'dist'))
  writeFileSync(join(folder, 'dist/kept.js'), '')
})

afterEach(() => {
  rmSync(folder, { recursive: true, force: true })
})

function build(): { readonly code: number | null; readonly stderr: string } {
  const { status, stderr } = spawnSync(process.execPath, [SCRIPT], { cwd: folder, encoding: 'utf8' })

  return { code: status, stderr }
}

describe('build-package', () => {
  it('refuses a folder that is not a package it builds, and leaves its dist/ alone', () => {
    expect(build()).toEqual({ code: 1, stderr: `No tsconfig.build.json in ${folder}, so it is not a package this script builds. Nothing was changed.\n` })
    expect(existsSync(join(folder, 'dist/kept.js'))).toBe(true)
  })

  it('empties dist/ in a package, so a deleted file is never published', () => {
    writeFileSync(join(folder, 'tsconfig.build.json'), '{')

    expect(build().code).toBe(1)
    expect(existsSync(join(folder, 'dist'))).toBe(false)
  })
})
