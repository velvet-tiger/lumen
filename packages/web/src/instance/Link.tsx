import type { ComponentProps } from 'react'
import { Link as RouterLink } from 'react-router'

import { appAddress } from './addresses.ts'

export type LinkProps = Omit<ComponentProps<'a'>, 'href'> & {
  /** An address in this app, from its start, such as `${basePath}/new`. Any other throws. */
  readonly to: string
}

/**
 * A link to another page of the app, with no page load, for an instance's own
 * components (ADR-0034). An app that installed `react-router` could get a
 * second copy, which would not see core's router. This has none of the
 * router's types, so core can change router without breaking an app.
 */
export function Link({ to, ...props }: LinkProps) {
  return <RouterLink {...props} to={appAddress(to)} />
}
