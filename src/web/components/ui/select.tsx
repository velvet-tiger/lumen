import type { ComponentProps } from 'react'

import { cn } from '../../lib/cn.ts'

/**
 * A styled native `<select>`. Native rather than Radix's select, which is not
 * installed: it works with the keyboard, screen readers and phone pickers as
 * it is.
 */
export function Select({ className, ...props }: ComponentProps<'select'>) {
  return (
    <select
      data-slot="select"
      className={cn(
        'h-8 w-full min-w-0 rounded-md border border-input bg-surface px-2.5 text-sm text-ink',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        'disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    />
  )
}
