import { createContext, useContext } from 'react'

import type { Brand } from './brand.ts'

/** The instance's brand. Set once, at the root of the app. */
export const BrandContext = createContext<Brand | null>(null)

/** The instance's brand. Throws if the app root did not provide one. */
export function useBrand(): Brand {
  const brand = useContext(BrandContext)

  if (brand === null) {
    throw new Error('useBrand called outside BrandContext. Render the app through LumenApp.')
  }

  return brand
}
