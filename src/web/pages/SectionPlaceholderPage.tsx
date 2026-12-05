import type { Workspace } from '../session/session.ts'
import type { Section } from '../shell/sections.ts'

/**
 * Stands in for a section with no screen of its own. Every section kind the
 * rail serves now has one (records, search and settings), so this shows
 * only if a new kind is added before its screen.
 */
export function SectionPlaceholderPage({ workspace, section }: { readonly workspace: Workspace; readonly section: Section }) {
  return (
    <div className="mx-auto max-w-3xl">
      {/* Focusable from script only: the shell moves focus here after navigation. */}
      <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
        {section.label} in {workspace.name}
      </h1>
      <div className="mt-6 rounded-lg border border-dashed border-border-strong bg-surface-sunken p-6 text-ink-muted">
        <p className="font-medium text-ink">Coming in L1.</p>
        <p className="mt-1">Nothing is stored in Lumen yet, so there is nothing to show here.</p>
      </div>
    </div>
  )
}
