import { useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useLocation, useParams } from 'react-router'

import { fetchAdminAccounts, fetchAdminWorkspace, REDACTION_REASONS, removeRevisionContent, renameWorkspace, setMemberRole } from '../api/adminApi.ts'
import type { AdminAccount, AdminAccounts, AdminWorkspaceDetail, RedactionReason } from '../api/adminApi.ts'
import { applyChange } from '../api/applyChange.ts'
import { messageOf } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import type { ReadState } from '../api/useApiRead.ts'
import { useInFlight } from '../api/useInFlight.ts'
import { ROLES } from '../api/workspaceApi.ts'
import type { Role } from '../api/workspaceApi.ts'
import { ConfirmDialog } from '../components/ConfirmDialog.tsx'
import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Button } from '../components/ui/button.tsx'
import { buttonVariants } from '../components/ui/button-variants.ts'
import { Input } from '../components/ui/input.tsx'
import { Label } from '../components/ui/label.tsx'
import { Select } from '../components/ui/select.tsx'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table.tsx'
import { AccountScreen } from '../pages/AccountScreen.tsx'
import { NotFoundPage } from '../pages/NotFoundPage.tsx'
import { carriedFromState } from '../pages/statusPageState.ts'
import { useSignedInSession } from '../session/sessionContext.ts'
import { InvitationExpiry } from '../workspace/InvitationExpiry.tsx'
import { roleLabel } from '../workspace/labels.ts'
import { RoleSelect } from '../workspace/RoleSelect.tsx'
import { ADMIN_PAGE_PATH } from './adminPaths.ts'

function roleFrom(value: string): Role | undefined {
  return ROLES.find((candidate) => candidate === value)
}

/**
 * `/admin/workspaces/:slug`: one workspace, for a platform admin. Rename it,
 * give an account a role, including owner, and see pending invitations.
 * Inviting new people stays with the workspace's owners, in its Settings.
 */
export function AdminWorkspacePage() {
  const { workspaceSlug = '' } = useParams()
  const { pathname, state } = useLocation()
  const linkState = carriedFromState(pathname, state)
  const { session, refresh } = useSignedInSession()
  const detail = useApiRead((signal) => fetchAdminWorkspace(workspaceSlug, signal), workspaceSlug)
  const accounts = useApiRead(fetchAdminAccounts, 'accounts')
  const [notice, setNotice] = useState<NoticeValue | null>(null)
  const { busy, run } = useInFlight()
  // When the page was opened, for marking invitations expired.
  const [now] = useState(() => Date.now())

  if (detail.state.kind === 'refused' && detail.state.status === 404) {
    return <NotFoundPage />
  }

  /** Reports a change, reads the workspace again, and the session too when the change was the admin's own. */
  const changed = async (text: string, ownChange: boolean): Promise<void> => {
    setNotice({ tone: 'success', text })
    detail.reload()

    if (ownChange) {
      try {
        await refresh()
      } catch (error: unknown) {
        setNotice({ tone: 'error', text: `${text} But Lumen could not reload your session: ${messageOf(error)} Reload the page.` })
      }
    }
  }
  const failed = (text: string): void => setNotice({ tone: 'error', text })

  const setRole = (accountId: string, label: string, email: string, role: Role): Promise<void> =>
    run(accountId, async () => {
      const outcome = await applyChange(() => setMemberRole(workspaceSlug, accountId, role))

      if (outcome.kind === 'failed') {
        failed(outcome.message)
        return
      }

      const verb = outcome.value.result === 'added' ? 'was added as' : 'is now'
      await changed(`${label} ${verb} ${roleLabel(role).toLowerCase()}.`, email === session.account.email)
    })

  return (
    <AccountScreen>
      <div className="flex flex-col gap-6">
        <div>
          {/* Focusable from script only: the shell moves focus here after navigation. */}
          <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
            {detail.state.kind === 'loaded' ? detail.state.value.workspace.name : 'Workspace'}
          </h1>
          <p className="mt-2 font-mono text-xs text-ink-muted">{workspaceSlug}</p>
        </div>

        <Notice notice={notice} />

        {detail.state.kind === 'loaded' ? (
          <>
            <RenameForm
              key={detail.state.value.workspace.name}
              current={detail.state.value.workspace.name}
              slug={workspaceSlug}
              onRenamed={(text) => void changed(text, session.workspaces.some((workspace) => workspace.slug === workspaceSlug))}
              onFailed={failed}
            />
            <MembersSection detail={detail.state.value} accounts={accounts.state} busy={busy} onSetRole={setRole} />
            <InvitationsSection detail={detail.state.value} now={now} />
            <RemoveContentSection slug={workspaceSlug} onRemoved={(text) => setNotice({ tone: 'success', text })} onFailed={failed} />
          </>
        ) : (
          <ReadStatus state={detail.state} what="the workspace" />
        )}

        <div>
          <Link className={buttonVariants({ variant: 'secondary' })} to={ADMIN_PAGE_PATH} state={linkState}>
            Back to admin
          </Link>
        </div>
      </div>
    </AccountScreen>
  )
}

function RenameForm({
  current,
  slug,
  onRenamed,
  onFailed,
}: {
  readonly current: string
  readonly slug: string
  readonly onRenamed: (message: string) => void
  readonly onFailed: (message: string) => void
}) {
  const [name, setName] = useState(current)
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setBusy(true)
    const outcome = await applyChange(() => renameWorkspace(slug, name))
    setBusy(false)

    if (outcome.kind === 'failed') {
      onFailed(outcome.message)
      return
    }

    onRenamed(`Renamed to ${outcome.value.name}.`)
  }

  return (
    <section aria-labelledby="rename-heading" className="flex flex-col gap-3">
      <h2 id="rename-heading" className="text-sm font-semibold text-ink">
        Name
      </h2>
      <form className="flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={(event) => void submit(event)}>
        <Label className="flex-1">
          Workspace name
          <Input required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
        </Label>
        <Button type="submit" disabled={busy || name.trim() === current} aria-busy={busy}>
          {busy ? 'Saving…' : 'Rename'}
        </Button>
      </form>
      <p className="text-sm text-ink-muted">The short name in the address stays the same.</p>
    </section>
  )
}

function MembersSection({
  detail,
  accounts,
  busy,
  onSetRole,
}: {
  readonly detail: AdminWorkspaceDetail
  readonly accounts: ReadState<AdminAccounts>
  /** The account whose role is being set, if any. */
  readonly busy: string | null
  readonly onSetRole: (accountId: string, label: string, email: string, role: Role) => Promise<void>
}) {
  return (
    <section aria-labelledby="admin-members-heading" className="flex flex-col gap-3">
      <h2 id="admin-members-heading" className="text-sm font-semibold text-ink">
        Members
      </h2>
      {detail.members.length === 0 ? (
        <p className="text-ink-muted">No members yet. The first member must be an owner.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Role</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {detail.members.map((member) => (
              <TableRow key={member.accountId}>
                <TableCell>{member.name}</TableCell>
                <TableCell className="text-ink-muted">{member.email}</TableCell>
                <TableCell>
                  <RoleSelect
                    label={`Role for ${member.name}`}
                    value={member.role}
                    disabled={busy !== null}
                    busy={busy === member.accountId}
                    onChange={(role) => void onSetRole(member.accountId, member.name, member.email, role)}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <h3 className="mt-2 font-medium text-ink">Add someone who has signed in</h3>
      {accounts.kind === 'loaded' ? (
        <AddMemberForm detail={detail} accounts={accounts.value.accounts} busy={busy !== null} onSetRole={onSetRole} />
      ) : (
        <ReadStatus state={accounts} what="the accounts" />
      )}
    </section>
  )
}

function AddMemberForm({
  detail,
  accounts,
  busy,
  onSetRole,
}: {
  readonly detail: AdminWorkspaceDetail
  readonly accounts: readonly AdminAccount[]
  readonly busy: boolean
  readonly onSetRole: (accountId: string, label: string, email: string, role: Role) => Promise<void>
}) {
  const memberIds = new Set(detail.members.map((member) => member.accountId))
  // Only accounts that may sign in, and are not members yet.
  const candidates = accounts.filter((account) => account.access === 'signed_in' && !memberIds.has(account.id))
  const [adding, setAdding] = useState('')
  const [role, setRole] = useState<Role>('owner')

  if (candidates.length === 0) {
    return <p className="text-sm text-ink-muted">Everyone who has signed in is already a member. Invite an address to sign in from the admin page first.</p>
  }

  const add = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const account = candidates.find((candidate) => candidate.id === adding)

    if (account !== undefined) {
      await onSetRole(account.id, account.name, account.email, role)
      setAdding('')
    }
  }

  return (
    <form className="flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={(event) => void add(event)}>
      <Label className="flex-1">
        Account
        <Select required value={adding} onChange={(event) => setAdding(event.target.value)}>
          <option value="" disabled>
            Choose someone
          </option>
          {candidates.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name} ({account.email})
            </option>
          ))}
        </Select>
      </Label>
      <Label className="sm:w-40">
        Role
        <Select value={role} onChange={(event) => setRole(roleFrom(event.target.value) ?? 'owner')}>
          {ROLES.map((option) => (
            <option key={option} value={option}>
              {roleLabel(option)}
            </option>
          ))}
        </Select>
      </Label>
      <Button type="submit" disabled={busy || adding === ''} aria-busy={busy}>
        {busy ? 'Adding…' : 'Add'}
      </Button>
    </form>
  )
}

function InvitationsSection({ detail, now }: { readonly detail: AdminWorkspaceDetail; readonly now: number }) {
  return (
    <section aria-labelledby="admin-invitations-heading" className="flex flex-col gap-3">
      <h2 id="admin-invitations-heading" className="text-sm font-semibold text-ink">
        Pending invitations
      </h2>
      {detail.invitations.length === 0 ? (
        <p className="text-ink-muted">No pending invitations.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Email</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Expires</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {detail.invitations.map((invitation) => (
              <TableRow key={invitation.id}>
                <TableCell>{invitation.email}</TableCell>
                <TableCell>{roleLabel(invitation.role)}</TableCell>
                <TableCell>
                  <InvitationExpiry expiresAt={invitation.expiresAt} now={now} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  )
}

/** Each reason in words, for the form. */
const REASON_LABELS: Readonly<Record<RedactionReason, string>> = {
  secret: 'A secret, such as a password or key',
  patient_information: 'Patient information',
  other: 'Something else',
}

function reasonFrom(value: string): RedactionReason | '' {
  return REDACTION_REASONS.find((candidate) => candidate === value) ?? ''
}

/** A whole number of 1 or more, or null while the field holds anything else. */
function revisionNumberFrom(text: string): number | null {
  const trimmed = text.trim()

  return /^\d+$/u.test(trimmed) && Number(trimmed) >= 1 ? Number(trimmed) : null
}

/**
 * Removes one revision's content (VEL-578, ADR-0021). The admin names the
 * record and the revision. The page shows no content, and the answer names
 * only the revision.
 */
function RemoveContentSection({
  slug,
  onRemoved,
  onFailed,
}: {
  readonly slug: string
  readonly onRemoved: (message: string) => void
  readonly onFailed: (message: string) => void
}) {
  const [recordId, setRecordId] = useState('')
  const [revisionText, setRevisionText] = useState('')
  const [reason, setReason] = useState<RedactionReason | ''>('')
  const [busy, setBusy] = useState(false)
  const id = recordId.trim()
  const revision = revisionNumberFrom(revisionText)
  const ready = id !== '' && revision !== null && reason !== ''

  const remove = async (): Promise<void> => {
    if (revision === null || reason === '') {
      onFailed('Enter a record id, a revision number of 1 or more, and a reason.')
      return
    }

    setBusy(true)
    const outcome = await applyChange(() => removeRevisionContent(slug, id, revision, reason))
    setBusy(false)

    if (outcome.kind === 'failed') {
      onFailed(outcome.message)
      return
    }

    onRemoved(`Removed the content of revision ${outcome.value.revision}. Its history now shows it as removed.`)
  }

  return (
    <section aria-labelledby="remove-content-heading" className="flex flex-col gap-3">
      <h2 id="remove-content-heading" className="text-sm font-semibold text-ink">
        Remove a revision’s content
      </h2>
      <p className="text-sm text-ink-muted">
        Use this when a revision holds a secret or patient information. Its title, short name, body, fields, summary and sources are cleared for everyone, in the history too. The revision keeps its number, time, who made it, status, owner, tags, classification and review date. You see no content here.
      </p>
      <div className="grid gap-3 sm:grid-cols-3 sm:items-end">
        <Label>
          Record id
          <Input value={recordId} onChange={(event) => setRecordId(event.target.value)} />
        </Label>
        <Label>
          Revision number
          <Input type="number" min={1} step={1} value={revisionText} onChange={(event) => setRevisionText(event.target.value)} />
        </Label>
        <Label>
          Reason
          <Select required value={reason} onChange={(event) => setReason(reasonFrom(event.target.value))}>
            <option value="" disabled>
              Choose a reason
            </option>
            {REDACTION_REASONS.map((option) => (
              <option key={option} value={option}>
                {REASON_LABELS[option]}
              </option>
            ))}
          </Select>
        </Label>
      </div>
      <div>
        <ConfirmDialog
          trigger={
            <Button variant="secondary" disabled={!ready || busy} aria-busy={busy}>
              Remove content…
            </Button>
          }
          title="Remove this revision’s content?"
          description="Its title, short name, body, fields, summary and sources are cleared for everyone, in the history too. This cannot be undone. The audit log keeps who removed it, when, the record, the revision and the reason, and no content."
          confirmLabel="Remove content"
          onConfirm={remove}
        />
      </div>
    </section>
  )
}
