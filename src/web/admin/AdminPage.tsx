import { useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useLocation } from 'react-router'

import { createWorkspace, fetchAdminAccounts, fetchAdminWorkspaces, inviteToSignIn, reinstateAccess, revokeAccess } from '../api/adminApi.ts'
import type { AdminAccount, AdminAccounts, AdminWorkspace } from '../api/adminApi.ts'
import { applyChange } from '../api/applyChange.ts'
import { messageOf } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import type { ReadState } from '../api/useApiRead.ts'
import { useInFlight } from '../api/useInFlight.ts'
import { ConfirmDialog } from '../components/ConfirmDialog.tsx'
import { Notice } from '../components/Notice.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Input } from '../components/ui/input.tsx'
import { Label } from '../components/ui/label.tsx'
import { Select } from '../components/ui/select.tsx'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table.tsx'
import { AccountScreen } from '../pages/AccountScreen.tsx'
import { NotFoundPage } from '../pages/NotFoundPage.tsx'
import { carriedFromState } from '../pages/statusPageState.ts'
import type { FromState } from '../pages/statusPageState.ts'
import { useSignedInSession } from '../session/sessionContext.ts'
import { formatDate } from '../workspace/labels.ts'
import { adminWorkspacePath } from './adminPaths.ts'
import { ContractingEntitiesPanel } from './ContractingEntitiesPanel.tsx'
import { slugFromName } from './slugFromName.ts'

/**
 * `/admin`: the platform admin's screens (ADR-0005). Workspaces: list, create
 * and open one to rename it or set roles. Accounts: list, invite an address
 * to sign in, revoke and reinstate access. Contracting entities: the
 * organisation-wide list vendors and policies choose from (ADR-0025).
 *
 * Every read and change goes through `/v1/admin`, the same routes an agent
 * would use. Anyone the server does not treat as a platform admin gets 404
 * there, and sees "Page not found" here.
 */
export function AdminPage() {
  const { pathname, state } = useLocation()
  const linkState = carriedFromState(pathname, state)
  const workspaces = useApiRead(fetchAdminWorkspaces, 'workspaces')
  const accounts = useApiRead(fetchAdminAccounts, 'accounts')
  const [notice, setNotice] = useState<NoticeValue | null>(null)
  const report = {
    onChanged: (text: string) => setNotice({ tone: 'success', text }),
    onFailed: (text: string) => setNotice({ tone: 'error', text }),
  }

  if ((workspaces.state.kind === 'refused' && workspaces.state.status === 404) || (accounts.state.kind === 'refused' && accounts.state.status === 404)) {
    return <NotFoundPage />
  }

  return (
    <AccountScreen>
      <div className="flex flex-col gap-8">
        <div>
          {/* Focusable from script only: the shell moves focus here after navigation. */}
          <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
            Admin
          </h1>
          <p className="mt-2 text-ink-muted">
            Workspaces, who may sign in, and the contracting entities. This shows each workspace's name, members and invitations, not its content.
          </p>
        </div>

        <Notice notice={notice} />

        <section aria-labelledby="admin-workspaces-heading" className="flex flex-col gap-3">
          <h2 id="admin-workspaces-heading" className="text-sm font-semibold text-ink">
            Workspaces
          </h2>
          {workspaces.state.kind === 'loaded' ? (
            <WorkspaceTable workspaces={workspaces.state.value} linkState={linkState} />
          ) : (
            <ReadStatus state={workspaces.state} what="the workspaces" />
          )}
          <h3 className="mt-2 font-medium text-ink">Create a workspace</h3>
          <CreateWorkspaceForm
            accounts={accounts.state}
            onCreated={(text) => {
              report.onChanged(text)
              workspaces.reload()
            }}
            onFailed={report.onFailed}
          />
        </section>

        <section aria-labelledby="admin-accounts-heading" className="flex flex-col gap-3">
          <h2 id="admin-accounts-heading" className="text-sm font-semibold text-ink">
            Accounts
          </h2>
          <InviteToSignInForm
            onInvited={(text) => {
              report.onChanged(text)
              accounts.reload()
            }}
            onFailed={report.onFailed}
          />
          {accounts.state.kind === 'loaded' ? (
            <AccountTables
              accounts={accounts.state.value}
              onChanged={(text) => {
                report.onChanged(text)
                accounts.reload()
              }}
              onFailed={report.onFailed}
            />
          ) : (
            <ReadStatus state={accounts.state} what="the accounts" />
          )}
        </section>

        {/* Only once an admin read has answered, so someone the server will turn away never sees or reads it. */}
        {workspaces.state.kind === 'loaded' || accounts.state.kind === 'loaded' ? (
          <ContractingEntitiesPanel onChanged={report.onChanged} onFailed={report.onFailed} />
        ) : null}
      </div>
    </AccountScreen>
  )
}

function WorkspaceTable({
  workspaces,
  linkState,
}: {
  readonly workspaces: readonly AdminWorkspace[]
  readonly linkState: FromState | undefined
}) {
  if (workspaces.length === 0) {
    return <p className="text-ink-muted">No workspaces yet.</p>
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Short name</TableHead>
          <TableHead>Members</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {workspaces.map((workspace) => (
          <TableRow key={workspace.id}>
            <TableCell>
              <Link className="font-medium text-accent underline-offset-2 hover:underline" to={adminWorkspacePath(workspace.slug)} state={linkState}>
                {workspace.name}
              </Link>
            </TableCell>
            <TableCell className="font-mono text-xs">{workspace.slug}</TableCell>
            <TableCell>{workspace.memberCount}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

/** The value of the owner picker that means "the admin creating it". */
const YOU = ''

type CreateCallbacks = {
  readonly onCreated: (message: string) => void
  readonly onFailed: (message: string) => void
}

/**
 * Sends a new workspace. When the admin is its owner, the session is read
 * again, so it appears in their workspace switcher.
 */
function useCreateWorkspace({ onCreated, onFailed }: CreateCallbacks) {
  const { refresh } = useSignedInSession()
  const { busy, run } = useInFlight()

  const create = (input: { readonly slug: string; readonly name: string; readonly owner: string }): Promise<boolean> => {
    let created = false

    return run('create', async () => {
      const outcome = await applyChange(() => createWorkspace({ slug: input.slug, name: input.name, ownerAccountId: input.owner === YOU ? null : input.owner }))

      if (outcome.kind === 'failed') {
        onFailed(outcome.message)
        return
      }

      created = true
      onCreated(`Created ${outcome.value.name}.`)

      if (input.owner === YOU) {
        try {
          await refresh()
        } catch (error: unknown) {
          onFailed(`Created ${outcome.value.name}, but Lumen could not reload your session: ${messageOf(error)} Reload the page.`)
        }
      }
    }).then(() => created)
  }

  return { busy: busy !== null, create }
}

function CreateWorkspaceForm({ accounts, ...callbacks }: CreateCallbacks & { readonly accounts: ReadState<AdminAccounts> }) {
  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  // Until the admin types a short name, it follows the name.
  const [slugEdited, setSlugEdited] = useState(false)
  const [owner, setOwner] = useState(YOU)
  const { busy, create } = useCreateWorkspace(callbacks)

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()

    if (await create({ slug, name, owner })) {
      setName('')
      setSlug('')
      setSlugEdited(false)
      setOwner(YOU)
    }
  }

  return (
    <form className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end" onSubmit={(event) => void submit(event)}>
      <Label>
        Name
        <Input
          required
          maxLength={100}
          value={name}
          onChange={(event) => {
            setName(event.target.value)

            if (!slugEdited) {
              setSlug(slugFromName(event.target.value))
            }
          }}
        />
      </Label>
      <Label>
        Short name, for the address
        <Input
          required
          maxLength={100}
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          value={slug}
          onChange={(event) => {
            setSlugEdited(true)
            setSlug(event.target.value)
          }}
        />
      </Label>
      <OwnerPicker accounts={accounts} value={owner} onChange={setOwner} />
      <Button type="submit" disabled={busy} aria-busy={busy}>
        {busy ? 'Creating…' : 'Create'}
      </Button>
    </form>
  )
}

/** Who will own the new workspace: the admin, or anyone else who has signed in. */
function OwnerPicker({
  accounts,
  value,
  onChange,
}: {
  readonly accounts: ReadState<AdminAccounts>
  readonly value: string
  readonly onChange: (owner: string) => void
}) {
  const { session } = useSignedInSession()
  const candidates =
    accounts.kind === 'loaded' ? accounts.value.accounts.filter((account) => account.access === 'signed_in' && account.email !== session.account.email) : []

  return (
    <div className="flex flex-col gap-1">
      <Label>
        First owner
        <Select value={value} onChange={(event) => onChange(event.target.value)}>
          <option value={YOU}>You</option>
          {candidates.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name} ({account.email})
            </option>
          ))}
        </Select>
      </Label>
      {accounts.kind === 'loaded' ? null : <ReadStatus state={accounts} what="the other accounts" />}
    </div>
  )
}

function InviteToSignInForm({ onInvited, onFailed }: { readonly onInvited: (message: string) => void; readonly onFailed: (message: string) => void }) {
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setBusy(true)
    const outcome = await applyChange(() => inviteToSignIn(email))
    setBusy(false)

    if (outcome.kind === 'failed') {
      onFailed(outcome.message)
      return
    }

    setEmail('')
    onInvited(`${outcome.value.email} may now sign in with Google. Once they have, give them a role in a workspace.`)
  }

  return (
    <form className="flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={(event) => void submit(event)}>
      <Label className="flex-1">
        Invite an address to sign in
        <Input type="email" required autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} />
      </Label>
      <Button type="submit" disabled={busy} aria-busy={busy}>
        {busy ? 'Inviting…' : 'Invite to sign in'}
      </Button>
    </form>
  )
}

const ACCESS_LABELS: Readonly<Record<AdminAccount['access'], string>> = {
  signed_in: 'Active',
  revoked: 'Revoked',
  not_invited: 'No invitation',
}

function AccessAction({
  email,
  revoked,
  onChanged,
  onFailed,
}: {
  readonly email: string
  readonly revoked: boolean
  readonly onChanged: (message: string) => void
  readonly onFailed: (message: string) => void
}) {
  const { session } = useSignedInSession()

  if (revoked) {
    const reinstate = async (): Promise<void> => {
      const outcome = await applyChange(() => reinstateAccess(email))

      if (outcome.kind === 'failed') {
        onFailed(outcome.message)
        return
      }

      onChanged(`Reinstated ${email}. They can sign in again, with the workspace roles they had.`)
    }

    return (
      <Button variant="secondary" size="sm" aria-label={`Reinstate ${email}`} onClick={() => void reinstate()}>
        Reinstate
      </Button>
    )
  }

  // The server refuses this too; there is no point offering it.
  if (email === session.account.email) {
    return null
  }

  const revoke = async (): Promise<void> => {
    const outcome = await applyChange(() => revokeAccess(email))

    if (outcome.kind === 'failed') {
      onFailed(outcome.message)
      return
    }

    onChanged(`Revoked ${email}. Their sessions have ended, and they cannot sign in until reinstated.`)
  }

  return (
    <ConfirmDialog
      trigger={
        <Button variant="ghost" size="sm" aria-label={`Revoke ${email}`}>
          Revoke
        </Button>
      }
      title={`Revoke ${email}?`}
      description="Their sessions end at once and they cannot sign in. Their workspace roles are kept, so reinstating gives back exactly what they had."
      confirmLabel="Revoke access"
      onConfirm={revoke}
    />
  )
}

function AccountTables({
  accounts,
  onChanged,
  onFailed,
}: {
  readonly accounts: AdminAccounts
  readonly onChanged: (message: string) => void
  readonly onFailed: (message: string) => void
}) {
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Email</TableHead>
            <TableHead>Access</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {accounts.accounts.map((account) => (
            <TableRow key={account.id}>
              <TableCell>
                {account.name} {account.platformAdmin ? <Badge tone="accent">Platform admin</Badge> : null}
              </TableCell>
              <TableCell className="text-ink-muted">{account.email}</TableCell>
              <TableCell>
                <Badge tone={account.access === 'signed_in' ? 'success' : 'danger'}>{ACCESS_LABELS[account.access]}</Badge>
              </TableCell>
              <TableCell className="text-right">
                {account.access === 'not_invited' ? null : (
                  <AccessAction email={account.email} revoked={account.access === 'revoked'} onChanged={onChanged} onFailed={onFailed} />
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <h3 className="mt-2 font-medium text-ink">Invited, not signed in yet</h3>
      {accounts.invitations.length === 0 ? (
        <p className="text-ink-muted">Everyone invited has signed in.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Email</TableHead>
              <TableHead>Invited</TableHead>
              <TableHead>Access</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {accounts.invitations.map((invitation) => (
              <TableRow key={invitation.id}>
                <TableCell>{invitation.email}</TableCell>
                <TableCell>
                  <time dateTime={invitation.invitedAt}>{formatDate(invitation.invitedAt)}</time>
                </TableCell>
                <TableCell>
                  <Badge tone={invitation.state === 'invited' ? 'neutral' : 'danger'}>{invitation.state === 'invited' ? 'Invited' : 'Revoked'}</Badge>
                </TableCell>
                <TableCell className="text-right">
                  <AccessAction email={invitation.email} revoked={invitation.state === 'revoked'} onChanged={onChanged} onFailed={onFailed} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  )
}
