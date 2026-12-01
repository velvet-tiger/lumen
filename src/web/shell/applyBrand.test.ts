import { describe, expect, it } from 'vitest'

import type { Brand } from '../../instance/brand.ts'
import { applyBrand, brandCssProperties } from './applyBrand.ts'

const acme: Brand = {
  name: 'Acme Notes',
  colours: { accent: '#123456', accentHover: '#0b2a4d', accentFg: '#fefefe' },
  Mark: () => null,
}

describe('brandCssProperties', () => {
  it('maps the instance colours to the token names in the stylesheet', () => {
    expect(brandCssProperties(acme.colours)).toEqual([
      ['--color-accent', '#123456'],
      ['--color-accent-hover', '#0b2a4d'],
      ['--color-accent-fg', '#fefefe'],
    ])
  })
})

describe('applyBrand', () => {
  it('sets the page title and the colour tokens on the root element', () => {
    applyBrand(acme, document.documentElement, document)

    expect(document.title).toBe('Acme Notes')
    expect(document.documentElement.style.getPropertyValue('--color-accent')).toBe('#123456')
    expect(document.documentElement.style.getPropertyValue('--color-accent-hover')).toBe('#0b2a4d')
    expect(document.documentElement.style.getPropertyValue('--color-accent-fg')).toBe('#fefefe')
  })
})
