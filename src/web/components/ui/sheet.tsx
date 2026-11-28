import * as DialogPrimitive from '@radix-ui/react-dialog'
import { XIcon } from 'lucide-react'
import type { ComponentProps } from 'react'

import { cn } from '../../lib/cn.ts'

/*
 * A panel fixed to the left edge, over a dimmed backdrop. It appears without
 * animation. Built on Radix's dialog, so it traps focus, closes on Escape and
 * returns focus to its trigger.
 */

export const Sheet = DialogPrimitive.Root
export const SheetTrigger = DialogPrimitive.Trigger
export const SheetClose = DialogPrimitive.Close

/**
 * The panel and its backdrop. Radix requires a title for screen readers, so
 * `title` is required here. Set `hideTitle` when the content already makes
 * the purpose obvious to sighted users.
 */
export function SheetContent({
  className,
  children,
  title,
  hideTitle = false,
  closeLabel = 'Close',
  titleClassName,
  ...props
}: ComponentProps<typeof DialogPrimitive.Content> & {
  readonly title: string
  readonly hideTitle?: boolean
  readonly closeLabel?: string
  readonly titleClassName?: string
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay data-slot="sheet-overlay" className="fixed inset-0 z-40 bg-black/50" />
      <DialogPrimitive.Content
        data-slot="sheet-content"
        // The title is the accessible name; there is no separate description.
        aria-describedby={undefined}
        className={cn('fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col shadow-xl outline-none', className)}
        {...props}
      >
        <DialogPrimitive.Title className={cn(hideTitle ? 'sr-only' : 'px-4 pt-4 text-base font-semibold', titleClassName)}>{title}</DialogPrimitive.Title>
        {children}
        <DialogPrimitive.Close
          className="absolute top-2 right-2 inline-flex size-10 items-center justify-center rounded-md opacity-80 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-ring"
          aria-label={closeLabel}
        >
          <XIcon className="size-5" aria-hidden="true" />
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}
