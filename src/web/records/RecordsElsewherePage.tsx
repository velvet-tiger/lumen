import { Link } from 'react-router'

import { useSignedInSession } from '../session/sessionContext.ts'
import type { Workspace } from '../session/session.ts'
import { sectionPath } from '../shell/sections.ts'
import type { Section } from '../shell/sections.ts'

/**
 * A section whose records all live in one other workspace, such as People,
 * which live in the person directory (plan §3). It points there, or says who can see them.
 */
export function RecordsElsewherePage({ workspace, section, homeSlug }: { readonly workspace: Workspace; readonly section: Section; readonly homeSlug: string }) {
  const { session } = useSignedInSession()
  const home = session.workspaces.find((candidate) => candidate.slug === homeSlug)

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-3">
      <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
        {section.label} in {workspace.name}
      </h1>
      <p className="text-ink">
        {section.label} are kept in one place for every workspace, not in {workspace.name}.
      </p>
      {home === undefined ? (
        <p className="text-ink-muted">You are not a member of that workspace. Ask a platform admin for access to read it.</p>
      ) : (
        <p>
          <Link className="text-accent underline underline-offset-2" to={sectionPath(home.slug, section.slug)}>
            Open {section.label} in {home.name}
          </Link>
        </p>
      )}
    </div>
  )
}
