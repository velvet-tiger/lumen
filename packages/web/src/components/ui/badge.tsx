import { cva } from 'class-variance-authority'
import type { VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'

import { cn } from '../../lib/cn.ts'

const badgeVariants = cva('inline-flex items-center gap-1 h-[22px] rounded-full px-2 text-xs font-medium whitespace-nowrap', {
  variants: {
    tone: {
      neutral: 'bg-neutral-soft text-neutral-ink',
      accent: 'bg-accent-soft text-accent-hover',
      warning: 'bg-warning-soft text-warning-ink',
      danger: 'bg-danger-soft text-danger-ink',
      success: 'bg-success-soft text-success-ink',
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
