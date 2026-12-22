import { useState } from 'react'
import type { ReactNode } from 'react'

import { Button } from './ui/button.tsx'
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from './ui/dialog.tsx'

export type ConfirmDialogProps = {
  /** The button that opens the dialog. */
  readonly trigger: ReactNode
  readonly title: string
  readonly description: ReactNode
  readonly confirmLabel: string
  /** Runs when the person confirms. The dialog closes when it settles. */
  readonly onConfirm: () => Promise<void>
}

/** Asks "are you sure?" before a change that is hard to undo, such as removing a member. */
export function ConfirmDialog({ trigger, title, description, confirmLabel, onConfirm }: ConfirmDialogProps) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const confirm = (): void => {
    setBusy(true)
    // The caller shows any failure; the dialog only waits for it.
    void onConfirm().finally(() => {
      setBusy(false)
      setOpen(false)
    })
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent title={title} description={description}>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="secondary" disabled={busy}>
              Cancel
            </Button>
          </DialogClose>
          <Button variant="danger" onClick={confirm} disabled={busy} aria-busy={busy}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
