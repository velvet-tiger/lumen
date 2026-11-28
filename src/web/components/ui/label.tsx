import type { ComponentProps } from 'react'

import { cn } from '../../lib/cn.ts'

/**
 * A form label. A plain `<label>`: Radix's label package is not installed,
 * and a native label already names its control for screen readers. Link
 * the control by nesting it or with `htmlFor`.
 */
export function Label({ className, ...props }: ComponentProps<'label'>) {
  return <label data-slot="label" className={cn('flex flex-col gap-1 text-sm font-medium text-ink', className)} {...props} />
}
