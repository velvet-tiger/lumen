import { readdirSync, readFileSync } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * Core never reaches into an instance: the instance is passed in (ADR-0032).
 *
 * A test and not oxlint's `no-restricted-imports`, which matches the text of
 * an import and not the file it names. `../instance/settings.ts` is core's own
 * contract from `src/server/db/` and would be the instance from `src/server/`.
 */

const SOURCE = fileURLToPath(new URL('../../', import.meta.url))
const INSTANCE = join(SOURCE, 'instance')
const CORE = ['server', 'web'].map((folder) => join(SOURCE, folder))
const SCANNED = new Set(['.ts', '.tsx', '.css', '.html'])

/** Every quoted relative path: imports, `import()`, `vi.mock`, `new URL` and CSS `@import` or `@source` alike. */
const RELATIVE_PATH = /(['"`])(\.\.?\/[^'"`\n]*)\1/gu

function reachesInstance(file: string, source: string): readonly string[] {
  return [...source.matchAll(RELATIVE_PATH)]
    .map((match) => match[2] ?? '')
    .filter((path) => {
      const target = resolve(dirname(file), path)

      return target === INSTANCE || target.startsWith(INSTANCE + sep)
    })
}

function coreFiles(): readonly string[] {
  return CORE.flatMap((folder) =>
    readdirSync(folder, { recursive: true, encoding: 'utf8' })
      .filter((path) => SCANNED.has(extname(path)))
      .map((path) => join(folder, path)),
  )
}

describe('core and the instance', () => {
  it('imports nothing from the instance in any core file', () => {
    const files = coreFiles()
    const offenders = files.flatMap((file) => reachesInstance(file, readFileSync(file, 'utf8')).map((path) => `${relative(SOURCE, file)}: ${path}`))

    expect(files.length).toBeGreaterThan(100)
    expect(offenders).toEqual([])
  })

  it('tells the instance from core’s own contract folder', () => {
    const up = '..'

    expect(reachesInstance(join(SOURCE, 'server/server.ts'), `import { a } from '${up}/instance/server/instance.ts'`)).toHaveLength(1)
    expect(reachesInstance(join(SOURCE, 'web/shell/x.tsx'), `await import("${up}/${up}/instance/web/brand.ts")`)).toHaveLength(1)
    expect(reachesInstance(join(SOURCE, 'server/db/seed.ts'), `import { a } from '${up}/instance/settings.ts'`)).toEqual([])
  })
})
