import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router'

import { useBrand } from '../brand/brandContext.ts'
import { buttonVariants } from '../components/ui/button-variants.ts'
import { fetchHealth } from '../health.ts'
import type { HealthReport } from '../health.ts'
import { returnPathFrom } from './statusPageState.ts'

type HealthState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'loaded'; readonly report: HealthReport }
  | { readonly kind: 'failed'; readonly message: string }

function describe(state: HealthState): string {
  switch (state.kind) {
    case 'loading':
      return 'Checking the service…'
    case 'failed':
      return `Could not reach the service: ${state.message}`
    case 'loaded':
      return state.report.status === 'ok'
        ? 'Service and database are up.'
        : 'The service is up, but the database is unavailable.'
  }
}

/**
 * Shows whether the service and its database are up. Linked from the account
 * menu, so it is there when something looks wrong but out of the way.
 */
export function StatusPage() {
  const brand = useBrand()
  const [health, setHealth] = useState<HealthState>({ kind: 'loading' })
  const returnPath = returnPathFrom(useLocation().state)

  useEffect(() => {
    const controller = new AbortController()

    fetchHealth(controller.signal).then(
      (report) => setHealth({ kind: 'loaded', report }),
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setHealth({ kind: 'failed', message: error instanceof Error ? error.message : String(error) })
        }
      },
    )

    return () => controller.abort()
  }, [])

  return (
    <main className="mx-auto max-w-2xl p-8">
      <p className="text-sm font-semibold tracking-wide text-accent">{brand.name}</p>
      <h1 className="mt-2 text-2xl font-medium text-ink">Service status</h1>
      <p className="mt-6 rounded-md border border-border bg-surface-sunken p-4 text-ink" role="status" data-testid="health">
        {describe(health)}
      </p>
      <Link className={buttonVariants({ variant: 'secondary', className: 'mt-6' })} to={returnPath}>
        Back to {brand.name}
      </Link>
    </main>
  )
}
