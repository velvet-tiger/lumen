import { useState } from 'react'
import type { FormEvent } from 'react'

import { API_KEY_ROLES, createMyApiKey, fetchMyApiKeys, revokeMyApiKey } from '../api/apiKeyApi.ts'
import type { ApiKey, ApiKeyRole, CreatedApiKey } from '../api/apiKeyApi.ts'
import { messageOf } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { useInFlight } from '../api/useInFlight.ts'
import { ConfirmDialog } from '../components/ConfirmDialog.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Input } from '../components/ui/input.tsx'
import { Label } from '../components/ui/label.tsx'
import { Select } from '../components/ui/select.tsx'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table.tsx'
import { formatDate, roleLabel } from '../workspace/labels.ts'

/** The longest key name the server takes (`API_KEY_NAME_MAX_CHARACTERS`). */
const KEY_NAME_MAX_LENGTH = 80

type Reported = { readonly onChanged: (message: string) => void; readonly onFailed: (message: string) => void }

/** What to tell a person when a key change is refused. The server's `error` code is the key. */
const KEY_REFUSAL_MESSAGES: ReadonlyMap<string, string> = new Map([
  ['not_found', 'Lumen could not find that key. It may have been removed, or you may no longer have access.'],
  ['forbidden', 'You cannot do that with an API key.'],
  ['no_workspace', 'You are not a member of any workspace, so a key would reach nothing. Ask an owner to add you.'],
  ['invalid_input', 'Check the name and the role, then try again.'],
  ['invalid_request', 'Lumen could not read that request. Check the form and try again.'],
])

function keyRefusalMessage(code: string): string {
  return KEY_REFUSAL_MESSAGES.get(code) ?? `Lumen refused that change. (Code: ${code}.)`
}

/**
 * The signed-in person's API keys. A key acts for them in every workspace they
 * are in, at the lower of the key's role and their role there. The full secret
 * is shown once, when the key is made.
 */
export function ApiKeysPanel({ onChanged, onFailed }: Reported) {
  const keys = useApiRead((signal) => fetchMyApiKeys(signal), 'api-keys:me')
  const [created, setCreated] = useState<CreatedApiKey | null>(null)

  const changed = (message: string): void => {
    onChanged(message)
    keys.reload()
  }

  return (
    <section aria-labelledby="api-keys-heading" className="flex flex-col gap-3">
      <h2 id="api-keys-heading" className="text-lg font-semibold text-ink">
        Your keys
      </h2>
      <p className="text-ink-muted">
        A key lets a script, a CI job or a scheduled agent act for you, in every workspace you are in. It never has more than the role you have there, nor
        more than the role you give it here. Its full secret is shown once, when you make it. Revoking a key stops it at its next request.
      </p>
      <p className="text-ink-muted">{KEY_NAME_VISIBILITY}</p>
      <NewKeyForm
        onCreated={(key) => {
          setCreated(key)
          changed(`Made the key ${key.key.name}.`)
        }}
        onFailed={onFailed}
      />
      {created === null ? null : <NewSecret created={created} onDismiss={() => setCreated(null)} />}
      {keys.state.kind !== 'loaded' ? (
        <ReadStatus state={keys.state} what="your API keys" />
      ) : keys.state.value.length === 0 ? (
        <p className="text-ink-muted">You have no API keys yet.</p>
      ) : (
        <KeyTable keys={keys.state.value} onChanged={changed} onFailed={onFailed} />
      )}
    </section>
  )
}

/** A key's name shows in the history of every record it changes (ADR-0018), so a person should name it knowing who reads it. */
export const KEY_NAME_VISIBILITY = 'Colleagues who can read a record will see the key’s name in its history.'

function NewKeyForm({ onCreated, onFailed }: { readonly onCreated: (created: CreatedApiKey) => void } & Pick<Reported, 'onFailed'>) {
  const [name, setName] = useState('')
  const [role, setRole] = useState<ApiKeyRole>('viewer')
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setBusy(true)

    try {
      const result = await createMyApiKey({ name, role })

      if (result.kind === 'refused') {
        onFailed(keyRefusalMessage(result.error))
      } else {
        onCreated(result.value)
        setName('')
      }
    } catch (error: unknown) {
      onFailed(messageOf(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form aria-label="Make an API key" className="flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={(event) => void submit(event)}>
      <Label className="flex-1">
        Key name
        <Input
          required
          maxLength={KEY_NAME_MAX_LENGTH}
          autoComplete="off"
          placeholder="For example, nightly import"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Label>
      <Label>
        Key role
        <Select value={role} onChange={(event) => setRole(event.target.value === 'editor' ? 'editor' : 'viewer')}>
          {API_KEY_ROLES.map((option) => (
            <option key={option} value={option}>
              {roleLabel(option)}
            </option>
          ))}
        </Select>
      </Label>
      <Button type="submit" disabled={busy} aria-busy={busy}>
        {busy ? 'Making…' : 'Make key'}
      </Button>
    </form>
  )
}

/** The new key's secret, once. It stays until the person dismisses it, and is never read again. */
function NewSecret({ created, onDismiss }: { readonly created: CreatedApiKey; readonly onDismiss: () => void }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null)

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(created.secret)
      setCopied('yes')
    } catch {
      // The clipboard can be refused. The secret stays on screen to copy by hand.
      setCopied('no')
    }
  }

  return (
    <div role="region" aria-label={`Secret for ${created.key.name}`} className="flex flex-col gap-2 rounded-md border border-border bg-surface p-3">
      <p className="font-medium text-ink">Copy this key now. Lumen will not show it again.</p>
      <code className="break-all rounded bg-surface-sunken p-2 font-mono text-sm text-ink" aria-label={`The key ${created.key.name}`}>
        {created.secret}
      </code>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={() => void copy()}>
          Copy key
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>
          I have copied it
        </Button>
        {copied === 'yes' ? <span role="status" className="text-ink-muted">Copied.</span> : null}
        {copied === 'no' ? <span role="status" className="text-ink-muted">The clipboard refused. Select the key and copy it by hand.</span> : null}
      </div>
    </div>
  )
}

function KeyTable({ keys, ...reported }: { readonly keys: readonly ApiKey[] } & Reported) {
  const { busy, run } = useInFlight()

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Role</TableHead>
          <TableHead>Key</TableHead>
          <TableHead>Made</TableHead>
          <TableHead>Last used</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {keys.map((key) => (
          <KeyRow key={key.id} apiKey={key} busy={busy} run={run} {...reported} />
        ))}
      </TableBody>
    </Table>
  )
}

function KeyRow({
  apiKey,
  busy,
  run,
  onChanged,
  onFailed,
}: {
  readonly apiKey: ApiKey
  readonly busy: string | null
  readonly run: (id: string, change: () => Promise<void>) => Promise<void>
} & Reported) {
  const revoke = (): Promise<void> =>
    run(apiKey.id, async () => {
      try {
        const result = await revokeMyApiKey(apiKey.id)

        if (result.kind === 'refused') {
          onFailed(keyRefusalMessage(result.error))
          return
        }

        onChanged(`Revoked the key ${apiKey.name}.`)
      } catch (error: unknown) {
        onFailed(messageOf(error))
      }
    })

  return (
    <TableRow>
      <TableCell>{apiKey.name}</TableCell>
      <TableCell className="text-ink-muted">{roleLabel(apiKey.role)}</TableCell>
      <TableCell className="font-mono text-sm text-ink-muted">{apiKey.display}</TableCell>
      <TableCell className="text-ink-muted">{formatDate(apiKey.createdAt)}</TableCell>
      <TableCell className="text-ink-muted">{apiKey.lastUsedAt === null ? 'Never' : formatDate(apiKey.lastUsedAt)}</TableCell>
      <TableCell>{apiKey.status === 'revoked' ? <Badge tone="warning">Revoked</Badge> : <Badge>Active</Badge>}</TableCell>
      <TableCell className="text-right whitespace-nowrap">
        {apiKey.status === 'active' ? (
          <ConfirmDialog
            trigger={
              <Button variant="ghost" size="sm" aria-label={`Revoke ${apiKey.name}`} disabled={busy !== null} aria-busy={busy === apiKey.id}>
                Revoke
              </Button>
            }
            title={`Revoke the key ${apiKey.name}?`}
            description="Anything that uses this key stops at its next request. The key stays in the list, with its last use."
            confirmLabel="Revoke"
            onConfirm={revoke}
          />
        ) : null}
      </TableCell>
    </TableRow>
  )
}
