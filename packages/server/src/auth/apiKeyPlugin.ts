import { apiKey } from '@better-auth/api-key'

/**
 * Workspace API keys (VEL-542) on Better Auth's API key plugin, pinned at 1.7.28
 * with `better-auth` (plan §7.4, ADR-0014).
 *
 * The plugin hashes a key's secret and checks each key on every request: it
 * refuses a disabled, deleted or unknown key. Lumen creates the key's row
 * itself, in the transaction that holds its audit entry (`services/apiKeys.ts`),
 * because the plugin's create call would write outside that transaction.
 *
 * A key belongs to the person who made it (ADR-0015), recorded as the plugin's
 * `referenceId`, which `accountId` names in the schema. Like the organisation
 * plugin (ADR-0003), the plugin's HTTP paths are closed, and the plugin's own
 * create and list calls are not used.
 */

/** The start of every key, so a key is easy to spot in a log or a secret scanner. */
export const API_KEY_PREFIX = 'lum_'

/** The type is named, because the one the compiler infers writes out a package this one does not depend on. */
export function apiKeyPlugin(): ReturnType<typeof apiKey> {
  return apiKey({
    defaultPrefix: API_KEY_PREFIX,
    // The plugin allows each key 10 requests a day unless told otherwise. Limits
    // per credential belong to VEL-549, so the plugin's own limit stays off.
    rateLimit: { enabled: false },
    // The plugin names its table `apikey` and its owner `referenceId`. Lumen names
    // them as it names every other workspace-owned table (ADR-0003).
    schema: { apikey: { modelName: 'apiKey', fields: { referenceId: 'accountId' } } },
  })
}

/**
 * Every HTTP path the plugin registers, read from the plugin itself, so a new
 * endpoint in a later version is closed without a change here. Better Auth
 * answers each one with 404 through `disabledPaths`.
 */
export function apiKeyPluginPaths(plugin: ReturnType<typeof apiKeyPlugin>): readonly string[] {
  return Object.values(plugin.endpoints)
    .map((endpoint) => endpoint.path)
    .filter((path): path is string => typeof path === 'string')
}
