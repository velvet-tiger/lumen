import { createContext, useContext } from 'react'
import type { ComponentProps, ReactNode } from 'react'

/**
 * The heading level of a record page's panels (VEL-649). A panel is an `h2`,
 * unless the layout places it in a section with its own heading, which is
 * the `h2`; then the panel is an `h3`. A panel's own subheadings sit one
 * level below the panel.
 */
type PanelLevel = 2 | 3

const PanelLevelContext = createContext<PanelLevel>(2)

/** Sets the heading level of the panels inside. */
export function PanelHeadingLevel({ level, children }: { readonly level: PanelLevel; readonly children: ReactNode }) {
  return <PanelLevelContext.Provider value={level}>{children}</PanelLevelContext.Provider>
}

/** A panel's heading, at the level its place in the layout gives it. */
export function PanelHeading(props: ComponentProps<'h2'>) {
  return useContext(PanelLevelContext) === 3 ? <h3 {...props} /> : <h2 {...props} />
}

/** A heading inside a panel, one level below the panel's own. */
export function PanelSubheading(props: ComponentProps<'h3'>) {
  return useContext(PanelLevelContext) === 3 ? <h4 {...props} /> : <h3 {...props} />
}
