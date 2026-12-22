import { useCallback } from 'react'
import { useNavigate as useRouterNavigate } from 'react-router'

export type Navigate = (to: string, options?: { readonly replace?: boolean }) => void

/**
 * Goes to an address in this app, such as after a save. `replace` leaves no
 * step to go back to, and moves no focus. Core's own router, as in `Link.tsx`.
 */
export function useNavigate(): Navigate {
  const navigate = useRouterNavigate()

  return useCallback((to, { replace = false } = {}) => void navigate(to, { replace }), [navigate])
}
