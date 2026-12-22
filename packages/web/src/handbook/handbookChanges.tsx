import { useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'

import { HandbookChangesContext } from './handbookChangesContext.ts'

/** Wraps every screen of the section that lists Pages, so the sidebar tree and the main screen share one change count. */
export function HandbookChangesProvider({ children }: { readonly children: ReactNode }) {
  const [version, setVersion] = useState(0)
  const changed = useCallback(() => setVersion((previous) => previous + 1), [])
  const value = useMemo(() => ({ version, changed }), [version, changed])

  return <HandbookChangesContext.Provider value={value}>{children}</HandbookChangesContext.Provider>
}
