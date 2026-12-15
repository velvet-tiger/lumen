import type { ComponentProps } from 'react'

import { cn } from '../../lib/cn.ts'

/** A single-line text field. 32px tall, like the button, so the two line up. */
export function Input({ className, type = 'text', ...props }: ComponentProps<'input'>) {
  return (
    <input
      data-slot="input"
      type={type}
      className={cn(
        'h-8 w-full min-w-0 rounded-md border border-input bg-surface px-2.5 text-sm text-ink placeholder:text-ink-faint hover:border-ink-faint/50',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        'disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger',
        className,
      )}
      {...props}
    />
  )
}
