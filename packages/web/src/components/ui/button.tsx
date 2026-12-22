import { Slot } from '@radix-ui/react-slot'
import type { VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'

import { cn } from '../../lib/cn.ts'
import { buttonVariants } from './button-variants.ts'

export type ButtonProps = ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    /** Render the single child instead of a `<button>`, keeping the styles. */
    readonly asChild?: boolean
  }

/** The one button component. Pick a `variant` rather than restyling it. */
export function Button({ className, variant, size, asChild = false, ...props }: ButtonProps) {
  const Component = asChild ? Slot : 'button'

  return <Component data-slot="button" className={cn(buttonVariants({ variant, size }), className)} {...props} />
}
