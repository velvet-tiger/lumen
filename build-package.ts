import { spawnSync } from 'node:child_process'
import { cpSync, globSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Builds the package in the working folder into its `dist/`: the compiled
 * entries, then the files in `src/` the compiler does not copy. A package's
 * `build` script names those files as patterns relative to `src/`.
 *
 * It empties `dist/` first, so a file deleted from `src/` is never published.
 */

/** A build that cannot be finished. Reported as a message rather than a stack. */
class BuildError extends Error {
  override readonly name = 'BuildError'
}

function compile(): void {
  const { status, error } = spawnSync('tsc', ['--project', 'tsconfig.build.json'], { stdio: 'inherit' })

  if (error !== undefined) {
    throw new BuildError(`Could not run tsc. Run this through \`npm run build\`. ${error.message}`)
  }

  if (status !== 0) {
    throw new BuildError('tsc found errors. Nothing was packaged.')
  }
}

function copyAssets(patterns: readonly string[]): void {
  for (const pattern of patterns) {
    const files = globSync(pattern, { cwd: 'src' })

    if (files.length === 0) {
      throw new BuildError(`No file in src/ matches ${pattern}.`)
    }

    for (const file of files) {
      cpSync(join('src', file), join('dist', file))
    }
  }
}

try {
  rmSync('dist', { recursive: true, force: true })
  compile()
  copyAssets(process.argv.slice(2))
} catch (error: unknown) {
  if (!(error instanceof BuildError)) {
    throw error
  }

  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
}
