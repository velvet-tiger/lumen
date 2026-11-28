import { cva } from 'class-variance-authority'
import type { VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'

import { cn } from '../../lib/cn.ts'

const badgeVariants = cva('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap', {
  variants: {
    tone: {
      neutral: 'bg-surface-sunken text-ink-muted',
      accent: 'bg-accent-soft text-accent-hover',
      warning: 'bg-warning-soft text-warning',
      danger: 'bg-danger-soft text-danger',
      success: 'bg-success-soft text-success',
    },
  },
  defaultVariants: {
    tone: 'neutral',
  },
})

export type BadgeProps = ComponentProps<'span'> & VariantProps<typeof badgeVariants>

/** A short status label. Not interactive. */
export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span data-slot="badge" className={cn(badgeVariants({ tone }), className)} {...props} />
}
