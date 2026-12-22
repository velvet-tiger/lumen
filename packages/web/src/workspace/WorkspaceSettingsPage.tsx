import { useState } from 'react'
import type { FormEvent } from 'react'
import { useNavigate } from 'react-router'

import { applyChange } from '../api/applyChange.ts'
import { messageOf } from '../api/request.ts'
import type { ApiResult } from '../api/request.ts'
import type { ReadState } from '../api/useApiRead.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { useInFlight } from '../api/useInFlight.ts'
import { cancelInvitation, changeRole, fetchInvitations, fetchMembers, invite, removeMember, resendInvitation, ROLES } from '../api/workspaceApi.ts'
import type { Invitation, Member, Role } from '../api/workspaceApi.ts'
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
import type { Workspace } from '../session/session.ts'
import { useSignedInSession } from '../session/sessionContext.ts'
import { useRail } from '../shell/sections.ts'
import { InvitationExpiry } from './InvitationExpiry.tsx'
import { formatDate, roleLabel } from './labels.ts'
import { RoleSelect } from './RoleSelect.tsx'
import { MemberKeysPanel } from '../keys/MemberKeysPanel.tsx'
import { TagsPanel } from './TagsPanel.tsx'
import { KelpiePanel } from './KelpiePanel.tsx'

/** The server's name for Kelpie in the providers `/v1/sections` lists. */
const KELPIE_PROVIDER_NAME = 'kelpie'

/**
 * A workspace's Settings section. Every member sees who is in it and its
 * tags. An owner also invites people, changes roles, removes members,
 * resends or cancels pending invitations, and connects the workspace to
 * Kelpie Cloud when the instance has Kelpie. Editors and owners manage the tags. The server decides each
 * change: someone who reached a change their role does not allow would get 403.
 */
export function WorkspaceSettingsPage({ workspace }: { readonly workspace: Workspace }) {
  const isOwner = workspace.role === 'owner'
  const hasKelpie = useRail().externalRefProviders.includes(KELPIE_PROVIDER_NAME)
  const members = useApiRead((signal) => fetchMembers(workspace.slug, signal), workspace.slug)
  // Only an owner may list invitations. Nobody else asks.
  const invitations = useApiRead(
    (signal): Promise<ApiResult<readonly Invitation[]>> =>
      isOwner ? fetchInvitations(workspace.slug, signal) : Promise.resolve({ kind: 'ok', status: 200, value: [] }),
    `${workspace.slug}:${isOwner ? 'owner' : 'member'}`,
  )
  const [notice, setNotice] = useState<NoticeValue | null>(null)

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <div>
        {/* Focusable from script only: the shell moves focus here after navigation. */}
        <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
          Settings for {workspace.name}
        </h1>
        <p className="mt-2 text-ink-muted">
          {isOwner ? 'You are an owner here, so you manage who is in this workspace.' : 'Only an owner of this workspace can change who is in it.'}
        </p>
      </div>

      <Notice notice={notice} />

      <section aria-labelledby="members-heading" className="flex flex-col gap-3">
        <h2 id="members-heading" className="text-sm font-semibold text-ink">
          Members
        </h2>
        <MembersList
          workspace={workspace}
          state={members.state}
          isOwner={isOwner}
          onChanged={(text) => {
            setNotice({ tone: 'success', text })
            members.reload()
          }}
          onFailed={(text) => setNotice({ tone: 'error', text })}
        />
      </section>

      {isOwner ? (
        <>
          <section aria-labelledby="invite-heading" className="flex flex-col gap-3">
            <h2 id="invite-heading" className="text-sm font-semibold text-ink">
              Invite someone
            </h2>
            <InviteForm
              workspace={workspace}
              onInvited={(text) => {
                setNotice({ tone: 'success', text })
                invitations.reload()
              }}
              onFailed={(text) => setNotice({ tone: 'error', text })}
            />
          </section>

          <section aria-labelledby="invitations-heading" className="flex flex-col gap-3">
            <h2 id="invitations-heading" className="text-sm font-semibold text-ink">
              Pending invitations
            </h2>
            <InvitationsList
              workspace={workspace}
              state={invitations.state}
              onChanged={(text) => {
                setNotice({ tone: 'success', text })
                invitations.reload()
              }}
              onFailed={(text) => setNotice({ tone: 'error', text })}
            />
          </section>
        </>
      ) : null}

      <TagsPanel workspace={workspace} onChanged={(text) => setNotice({ tone: 'success', text })} onFailed={(text) => setNotice({ tone: 'error', text })} />
      {isOwner ? (
        <>
          {hasKelpie ? (
            <KelpiePanel workspace={workspace} onChanged={(text) => setNotice({ tone: 'success', text })} onFailed={(text) => setNotice({ tone: 'error', text })} />
          ) : null}
          <MemberKeysPanel workspace={workspace} onChanged={(text) => setNotice({ tone: 'success', text })} onFailed={(text) => setNotice({ tone: 'error', text })} />
        </>
      ) : null}
    </div>
  )
}

type ChangeCallbacks = {
  readonly onChanged: (message: string) => void
  readonly onFailed: (message: string) => void
}

/**
 * The owner's changes to members: a role, or removal. After a change to the
 * person's own membership the session's workspaces and roles are stale, so
 * it is read again, and after removing themselves they go to `/`.
 */
function useMemberChanges(workspace: Workspace, { onChanged, onFailed }: ChangeCallbacks) {
  const { session, refresh } = useSignedInSession()
  const navigate = useNavigate()
  const { busy, run } = useInFlight()

  const afterOwnChange = async (removed: boolean): Promise<void> => {
    try {
      await refresh()
    } catch (error: unknown) {
      onFailed(`The change was saved, but Lumen could not reload your session: ${messageOf(error)} Reload the page.`)
      return
    }

    if (removed) {
      navigate('/')
    }
  }

  const apply = (member: Member, removed: boolean, call: () => Promise<ApiResult<null>>, success: string): Promise<void> =>
    run(member.accountId, async () => {
      const outcome = await applyChange(call)

      if (outcome.kind === 'failed') {
        onFailed(outcome.message)
        return
      }

      onChanged(success)

      if (member.email === session.account.email) {
        await afterOwnChange(removed)
      }
    })

  return {
    busy,
    setRole: (member: Member, role: Role) =>
      apply(member, false, () => changeRole(workspace.slug, member.accountId, role), `${member.name} is now ${roleLabel(role).toLowerCase()}.`),
    remove: (member: Member) =>
      apply(member, true, () => removeMember(workspace.slug, member.accountId), `${member.name} was removed from ${workspace.name}.`),
  }
}

function MembersList({
  workspace,
  state,
  isOwner,
  ...callbacks
}: ChangeCallbacks & { readonly workspace: Workspace; readonly state: ReadState<readonly Member[]>; readonly isOwner: boolean }) {
  const changes = useMemberChanges(workspace, callbacks)

  if (state.kind !== 'loaded') {
    return <ReadStatus state={state} what="the members" />
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Email</TableHead>
          <TableHead>Role</TableHead>
          {isOwner ? (
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          ) : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {state.value.map((member) => (
          <MemberRow key={member.accountId} workspace={workspace} member={member} isOwner={isOwner} changes={changes} />
        ))}
      </TableBody>
    </Table>
  )
}

/** One member. While any member change is in flight, every row's controls wait for it. */
function MemberRow({
  workspace,
  member,
  isOwner,
  changes,
}: {
  readonly workspace: Workspace
  readonly member: Member
  readonly isOwner: boolean
  readonly changes: ReturnType<typeof useMemberChanges>
}) {
  return (
    <TableRow>
      <TableCell>{member.name}</TableCell>
      <TableCell className="text-ink-muted">{member.email}</TableCell>
      <TableCell>
        {isOwner ? (
          <RoleSelect
            label={`Role for ${member.name}`}
            value={member.role}
            disabled={changes.busy !== null}
            busy={changes.busy === member.accountId}
            onChange={(role) => void changes.setRole(member, role)}
          />
        ) : (
          <Badge>{roleLabel(member.role)}</Badge>
        )}
      </TableCell>
      {isOwner ? (
        <TableCell className="text-right">
          <ConfirmDialog
            trigger={
              <Button variant="ghost" size="sm" aria-label={`Remove ${member.name}`} disabled={changes.busy !== null}>
                Remove
              </Button>
            }
            title={`Remove ${member.name}?`}
            description={`They lose access to ${workspace.name}. You can invite them again later.`}
            confirmLabel="Remove"
            onConfirm={() => changes.remove(member)}
          />
        </TableCell>
      ) : null}
    </TableRow>
  )
}

function InviteForm({ workspace, onInvited, onFailed }: { readonly workspace: Workspace; readonly onInvited: (message: string) => void; readonly onFailed: (message: string) => void }) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Role>('viewer')
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setBusy(true)
    const outcome = await applyChange(() => invite(workspace.slug, { email, role }))
    setBusy(false)

    if (outcome.kind === 'failed') {
      onFailed(outcome.message)
      return
    }

    setEmail('')
    onInvited(`Invited ${outcome.value.email} as ${roleLabel(outcome.value.role).toLowerCase()}. Tell them to sign in to Lumen and accept it.`)
  }

  return (
    <form className="flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={(event) => void submit(event)}>
      <Label className="flex-1">
        Email address
        <Input type="email" required autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} />
      </Label>
      <Label className="sm:w-40">
        Role
        <Select
          value={role}
          onChange={(event) => setRole(ROLES.find((candidate) => candidate === event.target.value) ?? 'viewer')}
        >
          {ROLES.map((option) => (
            <option key={option} value={option}>
              {roleLabel(option)}
            </option>
          ))}
        </Select>
      </Label>
      <Button type="submit" disabled={busy} aria-busy={busy}>
        {busy ? 'Inviting…' : 'Invite'}
      </Button>
    </form>
  )
}

function InvitationsList({
  workspace,
  state,
  onChanged,
  onFailed,
}: ChangeCallbacks & { readonly workspace: Workspace; readonly state: ReadState<readonly Invitation[]> }) {
  // When the list was first shown. Enough to mark an invitation expired; a
  // page left open for days shows it as expired once reloaded.
  const [now] = useState(() => Date.now())
  const { busy, run } = useInFlight()

  if (state.kind !== 'loaded') {
    return <ReadStatus state={state} what="the invitations" />
  }

  if (state.value.length === 0) {
    return <p className="text-ink-muted">No pending invitations.</p>
  }

  const resend = (invitation: Invitation): Promise<void> =>
    run(invitation.id, async () => {
      const outcome = await applyChange(() => resendInvitation(workspace.slug, invitation.id))

      if (outcome.kind === 'failed') {
        onFailed(outcome.message)
        return
      }

      onChanged(`Sent a new invitation to ${invitation.email}. It lasts until ${formatDate(outcome.value.expiresAt)}.`)
    })

  const cancel = async (invitation: Invitation): Promise<void> => {
    const outcome = await applyChange(() => cancelInvitation(workspace.slug, invitation.id))

    if (outcome.kind === 'failed') {
      onFailed(outcome.message)
      return
    }

    onChanged(`Cancelled the invitation to ${invitation.email}.`)
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Email</TableHead>
          <TableHead>Role</TableHead>
          <TableHead>Expires</TableHead>
          <TableHead>
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {state.value.map((invitation) => (
          <TableRow key={invitation.id}>
            <TableCell>{invitation.email}</TableCell>
            <TableCell>{roleLabel(invitation.role)}</TableCell>
            <TableCell>
              <InvitationExpiry expiresAt={invitation.expiresAt} now={now} />
            </TableCell>
            <TableCell className="text-right whitespace-nowrap">
              <Button
                variant="secondary"
                size="sm"
                aria-label={`Resend the invitation to ${invitation.email}`}
                disabled={busy !== null}
                aria-busy={busy === invitation.id}
                onClick={() => void resend(invitation)}
              >
                Resend
              </Button>{' '}
              <ConfirmDialog
                trigger={
                  <Button variant="ghost" size="sm" aria-label={`Cancel the invitation to ${invitation.email}`}>
                    Cancel
                  </Button>
                }
                title={`Cancel the invitation to ${invitation.email}?`}
                description="They will not be able to accept it. You can invite them again later."
                confirmLabel="Cancel invitation"
                onConfirm={() => cancel(invitation)}
              />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
