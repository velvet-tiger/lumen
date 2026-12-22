import { createElement, useMemo, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router'

import type { Workspace } from '../session/session.ts'
import { sectionPath } from '../shell/sections.ts'
import type { Section } from '../shell/sections.ts'
import { ComponentBoundary } from './ComponentBoundary.tsx'
import type { ScreenProps } from './componentTypes.ts'
import { createHeadingFocus, HeadingFocusContext } from './headingFocus.ts'
import { findScreen, MissingComponentsError, useInstanceComponents } from './instanceComponents.ts'
import { ScreenHeading } from './ScreenHeading.tsx'
import { screenPath } from './screenPath.ts'
import { useComponentWorkspace } from './useComponentWorkspace.ts'

/**
 * A section that shows a screen of the instance's own (ADR-0034), at any
 * address under the section. It stays mounted as the address changes, so the
 * caller keys it by workspace and screen.
 */
export function InstanceScreen({ workspace, section, screen }: { readonly workspace: Workspace; readonly section: Section; readonly screen: string }) {
  const { pathname, key } = useLocation()
  const [search] = useSearchParams()
  const path = useMemo(() => screenPath(pathname), [pathname])
  const [headingFocus] = useState(createHeadingFocus)

  return (
    <HeadingFocusContext value={headingFocus}>
      <ComponentBoundary
        what={`screen "${screen}"`}
        // Each navigation tries again, one back to the address that failed included.
        retryOn={key}
        loading={
          <>
            <ScreenHeading>{section.label}</ScreenHeading>
            <p role="status" className="mt-4 text-ink-muted">
              Loading…
            </p>
          </>
        }
        failed={
          <>
            <ScreenHeading>{section.label}</ScreenHeading>
            <p role="alert" className="mt-4 rounded-md bg-danger-soft p-3 text-sm text-danger">
              The screen "{screen}" stopped working. Open it again, or reload the page.
            </p>
          </>
        }
      >
        <FoundScreen screen={screen} workspace={useComponentWorkspace(workspace)} path={path} search={search} basePath={sectionPath(workspace.slug, section.slug)} />
      </ComponentBoundary>
    </HeadingFocusContext>
  )
}

/** Looks the component up inside the boundary, which reports one that is missing. */
function FoundScreen({ screen, ...props }: ScreenProps & { readonly screen: string }) {
  const Screen = findScreen(useInstanceComponents(), screen)

  if (Screen === undefined) {
    throw new MissingComponentsError(`This app has no component for the screen "${screen}".`)
  }

  return createElement(Screen, props)
}
