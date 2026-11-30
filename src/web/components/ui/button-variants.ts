import { cva } from 'class-variance-authority'

/**
 * Button styles, exported so a link can look like a button without nesting
 * one interactive element in another.
 */
export const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-colors ' +
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ' +
    'disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-primary text-primary-foreground hover:bg-action-hover active:bg-ink',
        secondary: 'border border-border-strong bg-surface text-ink hover:bg-sidebar-hover active:bg-active',
        ghost: 'text-ink hover:bg-sidebar-hover active:bg-active',
        danger: 'border border-danger/40 bg-surface text-danger hover:bg-danger-soft',
      },
      size: {
        // 40px tall, so it stays a comfortable tap target on a phone.
        md: 'h-10 px-4',
        sm: 'h-8 px-3 text-xs',
        icon: 'size-10',
      },
    },
    defaultVariants: {
      variant: 'primary',
      size: 'md',
    },
  },
)
