import type { ComponentProps } from 'react'

import { cn } from '../../lib/cn.ts'

/*
 * Table parts, in shadcn's shape. The wrapper scrolls sideways on a phone
 * rather than squeezing the columns.
 */

export function Table({ className, ...props }: ComponentProps<'table'>) {
  return (
    <div data-slot="table-container" className="w-full overflow-x-auto">
      <table data-slot="table" className={cn('w-full text-left text-sm text-ink', className)} {...props} />
    </div>
  )
}

export function TableHeader({ className, ...props }: ComponentProps<'thead'>) {
  return <thead data-slot="table-header" className={cn('text-ink-muted', className)} {...props} />
}

export function TableBody(props: ComponentProps<'tbody'>) {
  return <tbody data-slot="table-body" {...props} />
}

export function TableRow({ className, ...props }: ComponentProps<'tr'>) {
  return <tr data-slot="table-row" className={cn('border-t border-rule align-middle first:border-t-0', className)} {...props} />
}

export function TableHead({ className, ...props }: ComponentProps<'th'>) {
  return <th data-slot="table-head" scope="col" className={cn('h-9 pr-4 text-xs font-normal whitespace-nowrap last:pr-0', className)} {...props} />
}

export function TableCell({ className, ...props }: ComponentProps<'td'>) {
  return <td data-slot="table-cell" className={cn('py-3.5 pr-4 last:pr-0', className)} {...props} />
}
