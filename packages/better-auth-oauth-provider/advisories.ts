import { z } from 'zod'

/**
 * Asks npm for the advisories against one version of one package, as
 * `npm audit` does. `npm audit` cannot do it for the fork: it asks about the
 * fork's own name, which has none (ADR-0032).
 */

/** npm could not be asked, or its answer was not one. Never read as "no advisories". */
export class AdvisoryLookupError extends Error {
  override readonly name = 'AdvisoryLookupError'
}

const ENDPOINT = 'https://registry.npmjs.org/-/npm/v1/security/advisories/bulk'
const TIMEOUT_MS = 30_000

const advisorySchema = z.object({ url: z.string(), title: z.string(), severity: z.string(), vulnerable_versions: z.string() })

export type Advisory = z.infer<typeof advisorySchema>

/**
 * The advisories in npm's answer about `name`. npm answers `{}` when there are
 * none, and otherwise lists only those that match the version it was asked
 * about. Anything else is refused. Pure.
 */
export function readAdvisories(status: number, body: string, name: string): readonly Advisory[] {
  if (status !== 200) {
    throw new AdvisoryLookupError(`npm answered ${status} about ${name}.`)
  }

  let answer: unknown

  try {
    answer = JSON.parse(body)
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }

    throw new AdvisoryLookupError(`npm's answer about ${name} is not JSON.`, { cause: error })
  }

  const parsed = z.strictObject({ [name]: z.array(advisorySchema).min(1).optional() }).safeParse(answer)

  if (!parsed.success) {
    throw new AdvisoryLookupError(`npm's answer about ${name} is not in the form this script knows. ${z.prettifyError(parsed.error)}`)
  }

  return parsed.data[name] ?? []
}

/** Sends npm the name and the version, and nothing else. */
export async function fetchAdvisories(name: string, version: string, send: typeof fetch = fetch): Promise<readonly Advisory[]> {
  try {
    const response = await send(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ [name]: [version] }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })

    return readAdvisories(response.status, await response.text(), name)
  } catch (error: unknown) {
    // `fetch` rejects with a TypeError when it cannot connect, and with the signal's DOMException when time runs out.
    if (error instanceof TypeError || error instanceof DOMException) {
      throw new AdvisoryLookupError(`Could not ask npm about ${name}: ${error.message}`, { cause: error })
    }

    throw error
  }
}
