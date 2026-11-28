import { useEffect, useState } from 'react'

import { fetchHealth } from '../health.ts'
import type { HealthReport } from '../health.ts'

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
 * Placeholder home page. It proves the UI, routing, Tailwind and the API proxy
 * work together. TODO(LIT-17): replace with the app shell and workspace switcher.
 */
export function HomePage() {
  const [health, setHealth] = useState<HealthState>({ kind: 'loading' })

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
    <main className="mx-auto max-w-2xl p-8 font-sans text-slate-900">
      <h1 className="text-3xl font-semibold">Lumen</h1>
      <p className="mt-2 text-slate-600">The context layer for Literad and Nextrad.</p>
      <p className="mt-6 rounded border border-slate-200 bg-slate-50 p-4" data-testid="health">
        {describe(health)}
      </p>
    </main>
  )
}
