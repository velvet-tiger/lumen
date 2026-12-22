import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { testBrand } from '../testing/brand.ts'
import { BrandContext, useBrand } from './brandContext.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useBrand', () => {
  it('gives the brand the app root provides', () => {
    const { result } = renderHook(() => useBrand(), { wrapper: ({ children }) => <BrandContext value={testBrand}>{children}</BrandContext> })

    expect(result.current).toBe(testBrand)
  })

  it('throws outside a provider, so a screen never shows a made-up name', () => {
    // React also logs the error it rethrows.
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    expect(() => renderHook(() => useBrand())).toThrow('useBrand called outside BrandContext')
  })
})
