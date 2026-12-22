import { useId } from 'react'
import type { ReactNode } from 'react'

import { PanelHeading } from '../records/panelHeadings.tsx'

/** A card for a panel's content, named by its title. The heading is at the level the panel's place in the layout gives it. */
export function Panel({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  const headingId = useId()

  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-surface p-3">
      <PanelHeading id={headingId} className="text-sm font-semibold text-ink">
        {title}
      </PanelHeading>
      {children}
    </section>
  )
}
