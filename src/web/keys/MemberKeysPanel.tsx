import { fetchWorkspaceApiKeys, revokeWorkspaceApiKey } from '../api/apiKeyApi.ts'
import type { ApiKey } from '../api/apiKeyApi.ts'
import { messageOf } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { useInFlight } from '../api/useInFlight.ts'
import { ConfirmDialog } from '../components/ConfirmDialog.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table.tsx'
import type { Workspace } from '../session/session.ts'
import { formatDate, roleLabel } from '../workspace/labels.ts'

type Reported = { readonly onChanged: (message: string) => void; readonly onFailed: (message: string) => void }

/**
 * The API keys of this workspace's members, for its owner (VEL-542, ADR-0015). A
 * key acts for its person in every workspace they are in, so an owner can revoke
 * a key whose person is a member here. Nobody else sees these keys.
 */
export function MemberKeysPanel({ workspace, onChanged, onFailed }: { readonly workspace: Workspace } & Reported) {
  const keys = useApiRead((signal) => fetchWorkspaceApiKeys(workspace.slug, signal), `member-keys:${workspace.slug}`)
  const changed = (message: string): void => {
    onChanged(message)
    keys.reload()
  }

  return (
    <section aria-labelledby="member-keys-heading" className="flex flex-col gap-3">
      <h2 id="member-keys-heading" className="text-lg font-semibold text-ink">
        Members&apos; API keys
      </h2>
      <p className="text-ink-muted">
        Keys that members have made. Each acts for its member in every workspace they are in. You can revoke a key whose member is in this workspace.
      </p>
      {keys.state.kind !== 'loaded' ? (
        <ReadStatus state={keys.state} what="the members' API keys" />
      ) : keys.state.value.length === 0 ? (
        <p className="text-ink-muted">No member has made a key.</p>
      ) : (
        <MemberKeyTable workspace={workspace} keys={keys.state.value} onChanged={changed} onFailed={onFailed} />
      )}
    </section>
  )
}

function MemberKeyTable({ workspace, keys, ...reported }: { readonly workspace: Workspace; readonly keys: readonly ApiKey[] } & Reported) {
  const { busy, run } = useInFlight()

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Member</TableHead>
          <TableHead>Key</TableHead>
          <TableHead>Role</TableHead>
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
          <MemberKeyRow key={key.id} workspace={workspace} apiKey={key} busy={busy} run={run} {...reported} />
        ))}
      </TableBody>
    </Table>
  )
}

function MemberKeyRow({
  workspace,
  apiKey,
  busy,
  run,
  onChanged,
  onFailed,
}: {
  readonly workspace: Workspace
  readonly apiKey: ApiKey
  readonly busy: string | null
  readonly run: (id: string, change: () => Promise<void>) => Promise<void>
} & Reported) {
  const person = apiKey.personName ?? 'Unnamed member'

  const revoke = (): Promise<void> =>
    run(apiKey.id, async () => {
      try {
        const result = await revokeWorkspaceApiKey(workspace.slug, apiKey.id)

        if (result.kind === 'refused') {
          onFailed(result.error === 'not_found' ? 'Lumen could not find that key. It may already be revoked.' : `Lumen refused that change. (Code: ${result.error}.)`)
          return
        }

        onChanged(`Revoked ${person}'s key ${apiKey.name}.`)
      } catch (error: unknown) {
        onFailed(messageOf(error))
      }
    })

  return (
    <TableRow>
      <TableCell>{person}</TableCell>
      <TableCell>
        {apiKey.name} <span className="font-mono text-sm text-ink-muted">{apiKey.display}</span>
      </TableCell>
      <TableCell className="text-ink-muted">{roleLabel(apiKey.role)}</TableCell>
      <TableCell className="text-ink-muted">{formatDate(apiKey.createdAt)}</TableCell>
      <TableCell className="text-ink-muted">{apiKey.lastUsedAt === null ? 'Never' : formatDate(apiKey.lastUsedAt)}</TableCell>
      <TableCell>{apiKey.status === 'revoked' ? <Badge tone="warning">Revoked</Badge> : <Badge>Active</Badge>}</TableCell>
      <TableCell className="text-right whitespace-nowrap">
        {apiKey.status === 'active' ? (
          <ConfirmDialog
            trigger={
              <Button variant="ghost" size="sm" aria-label={`Revoke ${apiKey.name} of ${person}`} disabled={busy !== null} aria-busy={busy === apiKey.id}>
                Revoke
              </Button>
            }
            title={`Revoke ${person}'s key ${apiKey.name}?`}
            description="The key stops at its next request, for every workspace its member is in. The key stays in the list, with its last use."
            confirmLabel="Revoke"
            onConfirm={revoke}
          />
        ) : null}
      </TableCell>
    </TableRow>
  )
}
