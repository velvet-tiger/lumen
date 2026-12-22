import { readFileSync } from 'node:fs'

import { z } from 'zod'

export const UPSTREAM_NAME = '@better-auth/oauth-provider'

const manifestSchema = z.object({ version: z.string().regex(/^\d+\.\d+\.\d+\d{2}$/u) })

/**
 * The upstream version this fork holds: the fork's own without its last two
 * digits. `check-fork.ts` proves that it is the version of the tarball.
 */
export function readUpstreamVersion(): string {
  return manifestSchema.parse(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))).version.slice(0, -2)
}
