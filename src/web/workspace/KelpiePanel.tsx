import { useState } from 'react'
import type { FormEvent } from 'react'

import { applyChange } from '../api/applyChange.ts'
import { connectKelpie, disconnectKelpie, fetchKelpie, testKelpie } from '../api/kelpieApi.ts'
import type { KelpieConnection } from '../api/kelpieApi.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { useInFlight } from '../api/useInFlight.ts'
import { ConfirmDialog } from '../components/ConfirmDialog.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Input } from '../components/ui/input.tsx'
import { Label } from '../components/ui/label.tsx'
import type { Workspace } from '../session/session.ts'
import { formatDate } from './labels.ts'

/** Kelpie Cloud's Australian address. A new connection starts with it. */
const KELPIE_CLOUD_ADDRESS = 'https://au.kelpiecrm.com'

type Reported = { readonly onChanged: (message: string) => void; readonly onFailed: (message: string) => void }

/**
 * A workspace's Kelpie Cloud connection, in its Settings section. Only an owner
 * sees it (VEL-556, ADR-0024). The owner saves an address and a workspace key,
 * and Lumen checks the key. The saved key is never shown again: the field
 * clears after each save, and the page shows only its last four characters.
 */
export function KelpiePanel({ workspace, onChanged, onFailed }: { readonly workspace: Workspace } & Reported) {
  const connection = useApiRead((signal) => fetchKelpie(workspace.slug, signal), `kelpie:${workspace.slug}`)

  return (
    <section aria-labelledby="kelpie-heading" className="flex flex-col gap-3">
      <h2 id="kelpie-heading" className="text-lg font-semibold text-ink">
        Kelpie Cloud
      </h2>
      <p className="text-ink-muted">
        Connect this workspace to a Kelpie Cloud workspace with one of its workspace keys. Lumen keeps the key encrypted. It never shows the key again.
      </p>
      {connection.state.kind !== 'loaded' ? (
        <ReadStatus state={connection.state} what="the Kelpie Cloud connection" />
      ) : (
        <KelpieConnectionControls
          workspace={workspace}
          connection={connection.state.value}
          reload={connection.reload}
          onChanged={onChanged}
          onFailed={onFailed}
        />
      )}
    </section>
  )
}

function KelpieConnectionControls({
  workspace,
  connection,
  reload,
  onChanged,
  onFailed,
}: { readonly workspace: Workspace; readonly connection: KelpieConnection; readonly reload: () => void } & Reported) {
  const [address, setAddress] = useState(connection.baseUrl ?? KELPIE_CLOUD_ADDRESS)
  const [apiKey, setApiKey] = useState('')
  const { busy, run } = useInFlight()
  const connected = connection.status !== 'disconnected'

  const save = (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()

    return run('kelpie', async () => {
      const outcome = await applyChange(() => connectKelpie(workspace.slug, { baseUrl: address, apiKey }))
      // The key leaves the page state as soon as it is sent, whatever Kelpie answers.
      setApiKey('')
      reload()

      if (outcome.kind === 'failed') {
        onFailed(outcome.message)
        return
      }

      if (outcome.value.status === 'working') {
        onChanged(`Connected to the Kelpie workspace ${workspaceNameOf(outcome.value)}.`)
        return
      }

      onFailed(`Saved the key, but Kelpie did not accept it. ${outcome.value.lastError ?? 'Lumen could not check it.'}`)
    })
  }

  const test = (): Promise<void> =>
    run('kelpie', async () => {
      const outcome = await applyChange(() => testKelpie(workspace.slug))
      reload()

      if (outcome.kind === 'failed') {
        onFailed(outcome.message)
        return
      }

      if (outcome.value.status === 'working') {
        onChanged(`The Kelpie key works. It reaches ${workspaceNameOf(outcome.value)}.`)
        return
      }

      onFailed(`The Kelpie check failed. ${outcome.value.lastError ?? 'Lumen could not check it.'}`)
    })

  const disconnect = (): Promise<void> =>
    run('kelpie', async () => {
      const outcome = await applyChange(() => disconnectKelpie(workspace.slug))
      reload()

      if (outcome.kind === 'failed') {
        onFailed(outcome.message)
        return
      }

      onChanged('Removed the Kelpie key. The address is kept, so you need only the key to connect again.')
    })

  return (
    <div className="flex flex-col gap-4">
      <StatusLine connection={connection} />
      {connected ? <ConnectionDetails connection={connection} /> : null}

      <form aria-label="Kelpie Cloud connection" className="flex flex-col gap-3" onSubmit={(event) => void save(event)}>
        <Label>
          Kelpie Cloud address
          <Input type="url" required autoComplete="off" value={address} disabled={busy !== null} onChange={(event) => setAddress(event.target.value)} />
        </Label>
        <Label>
          Workspace key
          <Input
            type="password"
            required
            autoComplete="off"
            spellCheck={false}
            placeholder="kp_live_…"
            value={apiKey}
            disabled={busy !== null}
            onChange={(event) => setApiKey(event.target.value)}
          />
        </Label>
        <div>
          <Button type="submit" disabled={busy !== null} aria-busy={busy === 'kelpie'}>
            {connected ? 'Save and check' : 'Connect'}
          </Button>
        </div>
      </form>

      {connected ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => void test()}>
            Test connection
          </Button>
          <ConfirmDialog
            trigger={
              <Button type="button" variant="ghost" disabled={busy !== null}>
                Disconnect
              </Button>
            }
            title="Disconnect Kelpie Cloud?"
            description="Lumen deletes the saved key. The address is kept, so you need only the key to connect again."
            confirmLabel="Disconnect"
            onConfirm={disconnect}
          />
        </div>
      ) : null}
    </div>
  )
}

function workspaceNameOf(connection: KelpieConnection): string {
  return connection.kelpieWorkspace?.name ?? 'Kelpie'
}

function StatusLine({ connection }: { readonly connection: KelpieConnection }) {
  switch (connection.status) {
    case 'working':
      return <Badge tone="success">Working</Badge>
    case 'failing':
      return <Badge tone="danger">Failing</Badge>
    case 'disconnected':
      return <Badge>Not connected</Badge>
  }
}

function ConnectionDetails({ connection }: { readonly connection: KelpieConnection }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-sm">
      <dt className="text-ink-muted">Kelpie workspace</dt>
      <dd>{connection.kelpieWorkspace?.name ?? 'Not found yet'}</dd>
      <dt className="text-ink-muted">Address</dt>
      <dd className="break-all">{connection.baseUrl}</dd>
      <dt className="text-ink-muted">Key</dt>
      <dd>Ends in {connection.keyLastFour}</dd>
      <dt className="text-ink-muted">Last checked</dt>
      <dd>{connection.lastCheckedAt === null ? 'Never' : formatDate(connection.lastCheckedAt)}</dd>
      {connection.status === 'failing' ? (
        <>
          <dt className="text-ink-muted">Last error</dt>
          <dd className="text-danger-ink">{connection.lastError}</dd>
        </>
      ) : null}
    </dl>
  )
}
