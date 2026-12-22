import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { z } from 'zod'

/**
 * Better Auth's packages share state: the core's request context, and the
 * errors one throws and another recognises. npm can install two copies with no
 * warning, when an app or another of its packages asks for a different
 * version. Then the plugins run on one copy and the server on the other, and
 * `@better-auth/cimd` can load the original OAuth provider beside Lumen's fork
 * (ADR-0032).
 */

/** The install has a second copy of a Better Auth package, or not the fork. The message says how to fix it. */
export class BetterAuthInstallError extends Error {
  override readonly name = 'BetterAuthInstallError'
}

const PROVIDER = '@better-auth/oauth-provider'
const SHARED = ['better-auth', '@better-auth/core', PROVIDER] as const

/** Who must load the server's copy, and of what. */
const LOADERS: readonly (readonly [string, readonly string[]])[] = [
  ['better-auth', ['@better-auth/core']],
  [PROVIDER, ['better-auth', '@better-auth/core']],
  ['@better-auth/cimd', SHARED],
  ['@better-auth/api-key', SHARED],
]

const manifestSchema = z.object({
  name: z.string().optional(),
  dependencies: z.record(z.string(), z.string()).default({}),
  peerDependencies: z.record(z.string(), z.string()).default({}),
})

type Manifest = z.infer<typeof manifestSchema>

interface Installed {
  readonly folder: string
  /** The package's main file, which its own imports are resolved from. */
  readonly entry: string
  readonly manifest: Manifest
}

function readManifest(folder: string): Manifest {
  return manifestSchema.parse(JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')))
}

/** The package a file belongs to: the nearest folder above it whose package.json has a name. Better Auth exports no package.json to ask for. */
function packageOf(entry: string): Installed {
  let folder = dirname(entry)

  while (!(existsSync(join(folder, 'package.json')) && readManifest(folder).name !== undefined)) {
    if (dirname(folder) === folder) {
      throw new BetterAuthInstallError(`${entry} is in no package. Reinstall your app's packages.`)
    }

    folder = dirname(folder)
  }

  return { folder, entry, manifest: readManifest(folder) }
}

/** What `import name` loads in a file, with links followed. Null when nothing is found. */
function load(file: string, name: string): Installed | null {
  try {
    return packageOf(createRequire(file).resolve(name))
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'MODULE_NOT_FOUND') {
      return null
    }

    throw error
  }
}

function mustLoad(file: string, name: string): Installed {
  const found = load(file, name)

  if (found === null) {
    throw new BetterAuthInstallError(`${file} cannot find ${name}. Reinstall your app's packages.`)
  }

  return found
}

/** The `npm install` line that gives an app one copy: the server's own versions, named by the app. */
function fixFor(server: Manifest): string {
  return `npm install --save-exact ${SHARED.map((name) => `${name}@${server.dependencies[name]}`).join(' ')}`
}

/**
 * Refuses an install where the server and Better Auth's plugins load different
 * copies of a Better Auth package, or where the OAuth provider is not the fork
 * the server's package.json names. `serverFile` is any file of the server
 * package. It reads the disk and changes nothing.
 */
export function checkBetterAuthInstall(serverFile: string = fileURLToPath(import.meta.url)): void {
  const { manifest: server } = packageOf(serverFile)
  const fix = `Run this in your app, and remove any other version of it: ${fixFor(server)}`
  const [, fork] = /^npm:(@?[^@]+)@/u.exec(server.dependencies[PROVIDER] ?? '') ?? []
  const provider = mustLoad(serverFile, PROVIDER)

  if (fork === undefined || provider.manifest.name !== fork) {
    throw new BetterAuthInstallError(`${PROVIDER} must be ${fork ?? 'the fork the server names'}, but ${serverFile} loads ${provider.manifest.name} from ${provider.folder}. ${fix}`)
  }

  for (const [loader, names] of LOADERS) {
    const from = mustLoad(serverFile, loader)

    for (const name of names) {
      const own = mustLoad(serverFile, name)
      const other = load(from.entry, name)

      // `@better-auth/api-key` never asks for the OAuth provider, so it need not find one.
      if (other === null && !(name in from.manifest.dependencies || name in from.manifest.peerDependencies)) {
        continue
      }

      if (other?.folder !== own.folder) {
        throw new BetterAuthInstallError(`There must be one copy of ${name}. The server loads ${own.folder}, and ${loader} loads ${other?.folder ?? 'none'}. ${fix}`)
      }
    }
  }
}
