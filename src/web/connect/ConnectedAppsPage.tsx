import { useState } from 'react'

import { fetchConnections, revokeConnection } from '../api/oauthApi.ts'
import type { OAuthConnection } from '../api/oauthApi.ts'
import { refusalMessage } from '../api/refusalMessages.ts'
import { messageOf } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { useInFlight } from '../api/useInFlight.ts'
import { ConfirmDialog } from '../components/ConfirmDialog.tsx'
import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table.tsx'
import { AccountScreen } from '../pages/AccountScreen.tsx'
import { formatDate } from '../workspace/labels.ts'

/**
 * `/account/connected-apps`: the MCP clients the signed-in person approved
 * with OAuth (LIT-44, ADR-0019), beside their API keys. Only the person sees
 * their own. Revoking stops the app at its next request.
 */
export function ConnectedAppsPage() {
  const [notice, setNotice] = useState<NoticeValue | null>(null)
  const connections = useApiRead((signal) => fetchConnections(signal), 'oauth-connections:me')

  return (
    <AccountScreen>
      <div className="flex flex-col gap-6">
        <div>
          {/* Focusable from script only: the shell moves focus here after navigation. */}
          <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
            Connected apps
          </h1>
          <p className="mt-2 text-ink-muted">
            Apps such as Claude or ChatGPT that you let use Lumen as you. Each time you approve an app is a separate connection, with its own workspaces and access, revoked on its own. None reaches more than your own role.
          </p>
        </div>
        <Notice notice={notice} />
        {connections.state.kind !== 'loaded' ? (
          <ReadStatus state={connections.state} what="your connected apps" />
        ) : connections.state.value.length === 0 ? (
          <p className="text-ink-muted">You have not connected any apps.</p>
        ) : (
          <ConnectionTable
            connections={connections.state.value}
            onChanged={(text) => {
              setNotice({ tone: 'success', text })
              connections.reload()
            }}
            onFailed={(text) => setNotice({ tone: 'error', text })}
          />
        )}
      </div>
    </AccountScreen>
  )
}

const secondFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })

/** A connection's name for its Revoke button and dialog: the app, its access, its workspaces and when it was made. Pure. */
function connectionLabel(connection: OAuthConnection, time: (iso: string) => string): string {
  const name = connection.client.name ?? 'Unnamed app'
  const access = connection.access === 'write' ? 'Read and write' : 'Read'
  const workspaces = connection.workspaces.length === 0 ? 'no workspaces' : connection.workspaces.map((workspace) => workspace.name).join(', ')

  return `${name} (${access}: ${workspaces}), connected ${time(connection.createdAt)}`
}

/**
 * Each connection's label, unique where it can be: two connections with the
 * same app, access and workspaces made in the same minute get the time to the
 * second. Pure.
 */
function connectionLabels(connections: readonly OAuthConnection[]): ReadonlyMap<string, string> {
  const byMinute = connections.map((connection) => [connection.id, connectionLabel(connection, formatDate)] as const)
  const counts = new Map<string, number>()

  for (const [, label] of byMinute) {
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }

  return new Map(
    byMinute.map(([id, label]) => {
      const connection = connections.find((candidate) => candidate.id === id)

      return [id, (counts.get(label) ?? 0) > 1 && connection !== undefined ? connectionLabel(connection, (iso) => secondFormat.format(new Date(iso))) : label]
    }),
  )
}

/** What a revoke notice adds when the person has other live connections to the same app. Pure. */
function othersNotice(name: string, others: number): string {
  if (others === 0) {
    return ''
  }

  return others === 1 ? ` Your other connection to ${name} still works.` : ` Your ${others} other connections to ${name} still work.`
}

type Reported = { readonly onChanged: (message: string) => void; readonly onFailed: (message: string) => void }

function ConnectionTable({ connections, onChanged, onFailed }: { readonly connections: readonly OAuthConnection[] } & Reported) {
  const { busy, run } = useInFlight()
  const labels = connectionLabels(connections)

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>App</TableHead>
          <TableHead>Address</TableHead>
          <TableHead>Access</TableHead>
          <TableHead>Workspaces</TableHead>
          <TableHead>Connected</TableHead>
          <TableHead>Last used</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {connections.map((connection) => {
          const name = connection.client.name ?? 'Unnamed app'
          const access = connection.access === 'write' ? 'Read and write' : 'Read'
          const label = labels.get(connection.id) ?? name
          const others = connections.filter((other) => other.id !== connection.id && other.client.clientId === connection.client.clientId && other.status === 'live').length
          const revoke = (): Promise<void> =>
            run(connection.id, async () => {
              try {
                const result = await revokeConnection(connection.id)

                if (result.kind === 'refused') {
                  onFailed(refusalMessage(result.error))
                  return
                }

                onChanged(`Revoked ${label}.${othersNotice(name, others)}`)
              } catch (error: unknown) {
                onFailed(messageOf(error))
              }
            })

          return (
            <TableRow key={connection.id}>
              <TableCell>{name}</TableCell>
              <TableCell className="font-mono text-sm text-ink-muted">{connection.client.host ?? 'Unknown'}</TableCell>
              <TableCell className="text-ink-muted">{access}</TableCell>
              <TableCell className="text-ink-muted">{connection.workspaces.map((workspace) => workspace.name).join(', ') || 'None you still belong to'}</TableCell>
              <TableCell className="text-ink-muted">{formatDate(connection.createdAt)}</TableCell>
              <TableCell className="text-ink-muted">{connection.lastUsedAt === null ? 'Never' : formatDate(connection.lastUsedAt)}</TableCell>
              <TableCell>{connection.status === 'live' ? <Badge>Live</Badge> : <Badge tone="warning">Ended</Badge>}</TableCell>
              <TableCell className="text-right whitespace-nowrap">
                <ConfirmDialog
                  trigger={
                    <Button variant="ghost" size="sm" aria-label={`Revoke ${label}`} disabled={busy !== null} aria-busy={busy === connection.id}>
                      Revoke
                    </Button>
                  }
                  title={`Revoke ${label}?`}
                  description={
                    connection.status === 'live'
                      ? 'This connection stops at its next request. Your other connections to the app, on other devices or with other access, keep working.'
                      : 'This connection has already ended: nothing of it can be used. Revoking removes it from the list.'
                  }
                  confirmLabel="Revoke"
                  onConfirm={revoke}
                />
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
