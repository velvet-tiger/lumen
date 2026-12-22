import { Link } from 'react-router'

import { useBrand } from '../brand/brandContext.ts'
import { buttonVariants } from '../components/ui/button-variants.ts'

/**
 * Shown for any path that does not exist, and for a workspace the person
 * cannot see. The two look the same on purpose, so the page never reveals
 * which workspaces exist.
 */
export function NotFoundPage() {
  const brand = useBrand()

  return (
    <main className="flex min-h-full items-center justify-center bg-surface-sunken p-4">
      <div className="w-full max-w-md rounded-lg border border-border bg-surface-raised p-6">
        <p className="text-sm font-semibold tracking-wide text-accent">{brand.name}</p>
        <h1 tabIndex={-1} className="mt-2 text-2xl font-medium text-ink outline-none">
          Page not found
        </h1>
        <p className="mt-3 text-ink-muted">This page does not exist, or you do not have access to it.</p>
        <Link className={buttonVariants({ variant: 'secondary', className: 'mt-4' })} to="/">
          Back to {brand.name}
        </Link>
      </div>
    </main>
  )
}
