import { AdvisoryLookupError, fetchAdvisories } from './advisories.ts'
import { readUpstreamVersion, UPSTREAM_NAME } from './upstream.ts'

/**
 * `make audit` runs this after `npm audit`. Exits 1 when the upstream version
 * the fork holds has an advisory, and when npm could not be asked.
 */

try {
  const version = readUpstreamVersion()
  const advisories = await fetchAdvisories(UPSTREAM_NAME, version)

  if (advisories.length === 0) {
    process.stdout.write(`npm has no advisory against ${UPSTREAM_NAME}@${version}, which the fork holds.\n`)
  } else {
    const lines = advisories.map(({ severity, title, url, vulnerable_versions: versions }) => `  ${severity}: ${title} (${versions}) ${url}`)
    process.stderr.write(`${UPSTREAM_NAME}@${version}, which the fork holds, has ${advisories.length} advisories. Move the fork to a fixed version by REBASING.md.\n${lines.join('\n')}\n`)
    process.exitCode = 1
  }
} catch (error: unknown) {
  if (!(error instanceof AdvisoryLookupError)) {
    throw error
  }

  process.stderr.write(`${error.message} So nothing is known about its advisories. Try again.\n`)
  process.exitCode = 1
}
