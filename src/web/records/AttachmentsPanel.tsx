import { useRef, useState } from 'react'
import type { FormEvent } from 'react'

import { useApiRead } from '../api/useApiRead.ts'
import { useInFlight } from '../api/useInFlight.ts'
import { ConfirmDialog } from '../components/ConfirmDialog.tsx'
import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Button } from '../components/ui/button.tsx'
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
 * such as a Person, offers no upload.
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
      <PanelHeading id="attachments-heading" className="text-sm font-semibold text-ink">
        Attachments
      </PanelHeading>
      <Notice notice={notice} />
      {listed.state.kind === 'loaded' ? (
        <>
          <AttachmentItems
            workspaceSlug={workspaceSlug}
            list={listed.state.value}
            empty={acceptsUploads ? 'No attachments yet.' : 'This kind of record takes no files.'}
            canRemove={canChange}
            busy={busy}
            onRemove={remove}
          />
          {canChange && acceptsUploads ? (
            <UploadForm
              workspaceSlug={workspaceSlug}
              recordId={record.id}
              maxBytes={listed.state.value.maxBytes}
              onDone={(next) => {
                setNotice(next)
                listed.reload()
              }}
            />
          ) : null}
        </>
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
    return <p className="rounded-lg border border-border bg-surface p-5 text-ink-muted">{empty}</p>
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

function UploadForm({
  workspaceSlug,
  recordId,
  maxBytes,
  onDone,
}: {
  readonly workspaceSlug: string
  readonly recordId: string
  readonly maxBytes: number
  readonly onDone: (notice: NoticeValue) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const { busy, run } = useInFlight()
  const limit = formatBytes(maxBytes)

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()

    if (file === null) {
      return
    }

    // Checked here too, so a large file is refused before it is sent.
    if (file.size > maxBytes) {
      onDone({ tone: 'error', text: attachmentRefusalMessage('too_large', limit) })
      return
    }

    void run('upload', async () => {
      const outcome = await sendAttachmentChange(() => uploadAttachment(workspaceSlug, recordId, file), limit)

      if (outcome.kind === 'ok') {
        setFile(null)

        if (input.current !== null) {
          input.current.value = ''
        }

        onDone({ tone: 'success', text: `Attached ${outcome.value.fileName}.` })
      } else {
        onDone({ tone: 'error', text: outcome.message })
      }
    })
  }

  return (
    <form aria-label="Attach a file" className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-5" onSubmit={submit}>
      <Label>
        File
        <input ref={input} type="file" className="text-sm text-ink" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
      </Label>
      <span className="text-sm text-ink-muted">Files up to {limit}. Anyone who can see this record can download them.</span>
      <div>
        <Button type="submit" disabled={busy !== null || file === null} aria-busy={busy !== null}>
          {busy === null ? 'Attach' : 'Attaching…'}
        </Button>
      </div>
    </form>
  )
}
