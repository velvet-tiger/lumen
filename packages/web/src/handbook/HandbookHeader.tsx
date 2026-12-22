import { Link } from 'react-router'

import { buttonVariants } from '../components/ui/button-variants.ts'
import { newRecordPath } from '../records/recordSections.ts'
import { canWriteIn } from '../records/useRecordType.ts'
import type { Workspace } from '../session/session.ts'
import type { Section } from '../shell/sections.ts'
import { HANDBOOK_LIST_VIEW, handbookViewPath } from './handbookPaths.ts'

/** The heading and actions of the handbook's landing and Arrange screens. */
export function HandbookHeader({ workspace, section }: { readonly workspace: Workspace; readonly section: Section }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {/* Focusable from script only: the shell moves focus here after navigation. */}
      <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
        {section.label} in {workspace.name}
      </h1>
      <div className="flex gap-2">
        <Link className={buttonVariants({ variant: 'ghost' })} to={handbookViewPath(workspace.slug, section.slug, HANDBOOK_LIST_VIEW)}>
          Show as a list
        </Link>
        {canWriteIn(workspace) ? (
          <Link className={buttonVariants()} to={newRecordPath(workspace.slug, section.slug)}>
            New page
          </Link>
        ) : null}
      </div>
    </div>
  )
}
