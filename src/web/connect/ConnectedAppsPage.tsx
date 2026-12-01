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

type Reported = { readonly onChanged: (message: string) => void; readonly onFailed: (message: string) => void }

function ConnectionTable({ connections, onChanged, onFailed }: { readonly connections: readonly OAuthConnection[] } & Reported) {
  const { busy, run } = useInFlight()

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
          <TableHead>
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {connections.map((connection) => {
          const name = connection.client.name ?? 'Unnamed app'
          const revoke = (): Promise<void> =>
            run(connection.id, async () => {
              try {
                const result = await revokeConnection(connection.id)

                if (result.kind === 'refused') {
                  onFailed(refusalMessage(result.error))
                  return
                }

                onChanged(`Revoked ${name}.`)
              } catch (error: unknown) {
                onFailed(messageOf(error))
              }
            })

          return (
            <TableRow key={connection.id}>
              <TableCell>{name}</TableCell>
              <TableCell className="font-mono text-sm text-ink-muted">{connection.client.host ?? 'Unknown'}</TableCell>
              <TableCell className="text-ink-muted">{connection.access === 'write' ? 'Read and write' : 'Read'}</TableCell>
              <TableCell className="text-ink-muted">{connection.workspaces.map((workspace) => workspace.name).join(', ') || 'None you still belong to'}</TableCell>
              <TableCell className="text-ink-muted">{formatDate(connection.createdAt)}</TableCell>
              <TableCell className="text-ink-muted">{connection.lastUsedAt === null ? 'Never' : formatDate(connection.lastUsedAt)}</TableCell>
              <TableCell className="text-right whitespace-nowrap">
                <ConfirmDialog
                  trigger={
                    <Button variant="ghost" size="sm" aria-label={`Revoke ${name}, connected ${formatDate(connection.createdAt)}`} disabled={busy !== null} aria-busy={busy === connection.id}>
                      Revoke
                    </Button>
                  }
                  title={`Revoke ${name}, connected ${formatDate(connection.createdAt)}?`}
                  description="This connection stops at its next request. Your other connections to the app, on other devices or with other access, keep working."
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
