import { useMemo } from 'react'

import type { Workspace } from '../session/session.ts'
import type { ComponentWorkspace } from './componentTypes.ts'

/** The workspace as an instance's component sees it. The same object until it changes, so an effect may depend on it. */
export function useComponentWorkspace({ id, slug, name, role }: Workspace): ComponentWorkspace {
  return useMemo(() => ({ id, slug, name, role }), [id, slug, name, role])
}
