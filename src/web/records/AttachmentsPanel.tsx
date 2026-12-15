import { useState } from 'react'
import type { FormEvent } from 'react'

import { useApiRead } from '../api/useApiRead.ts'
import { useInFlight } from '../api/useInFlight.ts'
import { ConfirmDialog } from '../components/ConfirmDialog.tsx'
import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Button } from '../components/ui/button.tsx'
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from '../components/ui/dialog.tsx'
import { Label } from '../components/ui/label.tsx'
import { PanelHeading } from './panelHeadings.tsx'
import { attachmentPath, fetchAttachments, removeAttachment, sendAttachmentChange, uploadAttachment } from './attachmentApi.ts'
import type { Attachment, AttachmentList } from './attachmentApi.ts'
import { formatBytes } from './attachmentMarkdown.ts'
import { actorLabel } from './historyLabels.ts'
import type { LumenRecord } from './recordApi.ts'
import { formatTime } from './recordLabels.ts'
import { attachmentRefusalMessage } from './recordMessages.ts'

/**
 * A record's files (VEL-530, ADR-0023): each with its size, who added it and
 * when, and a link that downloads it through Lumen. Anyone who can see the
 * record sees them. Editors and owners add and remove files; viewers, and
 * anyone on an archived record, see no controls. A type that takes no files,
 * such as a Person, offers no upload. A file is added from a dialog that the
 * button beside the heading opens (VEL-650).
 */
export function AttachmentsPanel({
  workspaceSlug,
  record,
  writable,
  acceptsUploads,
}: {
  readonly workspaceSlug: string
  readonly record: LumenRecord
  readonly writable: boolean
  /** False for a type that takes no attachments. */
  readonly acceptsUploads: boolean
}) {
  const listed = useApiRead((signal) => fetchAttachments(workspaceSlug, record.id, signal), `${workspaceSlug}:${record.id}:attachments`)
  const [notice, setNotice] = useState<NoticeValue | null>(null)
  const { busy, run } = useInFlight()
  const canChange = writable && record.archivedAt === null

  const remove = (attachment: Attachment): Promise<void> =>
    run(attachment.id, async () => {
      const outcome = await sendAttachmentChange(() => removeAttachment(workspaceSlug, record.id, attachment.id), null)
      setNotice(outcome.kind === 'ok' ? { tone: 'success', text: `Removed ${attachment.fileName}.` } : { tone: 'error', text: outcome.message })
      listed.reload()
    })

  return (
    <section aria-labelledby="attachments-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PanelHeading id="attachments-heading" className="text-sm font-semibold text-ink">
          Attachments
        </PanelHeading>
        {listed.state.kind === 'loaded' && canChange && acceptsUploads ? (
          <UploadDialog
            workspaceSlug={workspaceSlug}
            recordId={record.id}
            maxBytes={listed.state.value.maxBytes}
            onAttached={(fileName) => {
              setNotice({ tone: 'success', text: `Attached ${fileName}.` })
              listed.reload()
            }}
          />
        ) : null}
      </div>
      <Notice notice={notice} />
      {listed.state.kind === 'loaded' ? (
        <AttachmentItems
          workspaceSlug={workspaceSlug}
          list={listed.state.value}
          empty={acceptsUploads ? 'No attachments yet.' : 'This kind of record takes no files.'}
          canRemove={canChange}
          busy={busy}
          onRemove={remove}
        />
      ) : (
        <ReadStatus state={listed.state} what="the attachments" />
      )}
    </section>
  )
}

function AttachmentItems({
  workspaceSlug,
  list,
  empty,
  canRemove,
  busy,
  onRemove,
}: {
  readonly workspaceSlug: string
  readonly list: AttachmentList
  /** What an empty list says. */
  readonly empty: string
  readonly canRemove: boolean
  readonly busy: string | null
  readonly onRemove: (attachment: Attachment) => Promise<void>
}) {
  if (list.attachments.length === 0) {
    return <p className="rounded-lg border border-border bg-surface p-4 text-ink-muted">{empty}</p>
  }

  return (
    <>
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
        {list.attachments.map((attachment) => (
          <li key={attachment.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
            <span className="flex flex-col gap-0.5">
              <a className="font-medium text-accent hover:underline" href={attachmentPath(workspaceSlug, attachment.recordId, attachment.id)}>
                {attachment.fileName}
              </a>
              <span className="text-ink-muted">
                {formatBytes(attachment.sizeBytes)} · added by {actorLabel({ ...attachment.uploader, credential: null })} on {formatTime(attachment.createdAt)}
              </span>
            </span>
            {canRemove ? (
              <ConfirmDialog
                trigger={
                  <Button variant="secondary" size="sm" disabled={busy === attachment.id} aria-label={`Remove ${attachment.fileName}`}>
                    Remove
                  </Button>
                }
                title={`Remove ${attachment.fileName}?`}
                description="The file is deleted for everyone. An image of it in the body stops showing. This cannot be undone."
                confirmLabel="Remove"
                onConfirm={() => onRemove(attachment)}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {list.truncated ? <p className="text-sm text-ink-muted">Showing the first attachments only. This record has more.</p> : null}
    </>
  )
}

/**
 * The "Attach a file" button and the dialog it opens. A successful upload
 * closes the dialog and tells the panel, which says so and reads the list
 * again. A refusal stays in the dialog, so the person can pick another file.
 * Closing the dialog forgets the chosen file and any refusal.
 */
function UploadDialog({
  workspaceSlug,
  recordId,
  maxBytes,
  onAttached,
}: {
  readonly workspaceSlug: string
  readonly recordId: string
  readonly maxBytes: number
  readonly onAttached: (fileName: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [refusal, setRefusal] = useState<NoticeValue | null>(null)
  const { busy, run } = useInFlight()
  const limit = formatBytes(maxBytes)

  const changeOpen = (next: boolean): void => {
    // An upload in flight finishes before the dialog can close.
    if (busy !== null) {
      return
    }

    setOpen(next)

    if (!next) {
      setFile(null)
      setRefusal(null)
    }
  }

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()

    if (file === null) {
      return
    }

    // Checked here too, so a large file is refused before it is sent.
    if (file.size > maxBytes) {
      setRefusal({ tone: 'error', text: attachmentRefusalMessage('too_large', limit) })
      return
    }

    void run('upload', async () => {
      const outcome = await sendAttachmentChange(() => uploadAttachment(workspaceSlug, recordId, file), limit)

      if (outcome.kind === 'ok') {
        setOpen(false)
        setFile(null)
        setRefusal(null)
        onAttached(outcome.value.fileName)
      } else {
        setRefusal({ tone: 'error', text: outcome.message })
      }
    })
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm">
          Attach a file
        </Button>
      </DialogTrigger>
      <DialogContent title="Attach a file" description={`Files up to ${limit}. Anyone who can see this record can download them.`}>
        <form aria-label="Attach a file" className="flex flex-col gap-4" onSubmit={submit}>
          <Notice notice={refusal} />
          <Label>
            File
            <input
              type="file"
              className="text-sm text-ink"
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null)
                setRefusal(null)
              }}
            />
          </Label>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="secondary" disabled={busy !== null}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={busy !== null || file === null} aria-busy={busy !== null}>
              {busy === null ? 'Attach' : 'Attaching…'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
