import type { OAuthConnection } from '../api/oauthApi.ts'
import { formatDate } from '../workspace/labels.ts'

/**
 * How a connection is named on screen, on Connected apps and on the consent
 * page alike (VEL-550): the app, its access, its workspaces and when it was
 * made, so two connections to one app can be told apart. The consent page
 * names the app by its host, as its heading does, since a client's name is
 * only what it says it is (ADR-0019); Connected apps uses the name.
 */

/** How the app is named in a label: by the client's own name, or by its host. */
export type AppNaming = 'name' | 'host'

const secondFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })

/** A connection's name for its Revoke button and dialog: the app, its access, its workspaces and when it was made. Pure. */
function connectionLabel(connection: OAuthConnection, naming: AppNaming, time: (iso: string) => string): string {
  const name = naming === 'host' ? (connection.client.host ?? 'an unknown address') : (connection.client.name ?? 'Unnamed app')
  const access = connection.access === 'write' ? 'Read and write' : 'Read'
  const workspaces = connection.workspaces.length === 0 ? 'no workspaces' : connection.workspaces.map((workspace) => workspace.name).join(', ')

  return `${name} (${access}: ${workspaces}), connected ${time(connection.createdAt)}`
}

/**
 * Each connection's label, unique where it can be: two connections with the
 * same app, access and workspaces made in the same minute get the time to the
 * second. Pure.
 */
export function connectionLabels(connections: readonly OAuthConnection[], naming: AppNaming): ReadonlyMap<string, string> {
  const byMinute = connections.map((connection) => [connection.id, connectionLabel(connection, naming, formatDate)] as const)
  const counts = new Map<string, number>()

  for (const [, label] of byMinute) {
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }

  return new Map(
    byMinute.map(([id, label]) => {
      const connection = connections.find((candidate) => candidate.id === id)

      return [id, (counts.get(label) ?? 0) > 1 && connection !== undefined ? connectionLabel(connection, naming, (iso) => secondFormat.format(new Date(iso))) : label]
    }),
  )
}
