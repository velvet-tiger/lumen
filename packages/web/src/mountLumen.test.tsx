import { act, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { mountLumen } from './mountLumen.tsx'
import { testBrand } from './testing/brand.ts'

beforeEach(() => {
  document.title = 'Not started'
  document.body.innerHTML = '<div id="root"></div>'
  // Never answers, so the app stays on its loading page.
  vi.stubGlobal('fetch', () => new Promise<Response>(() => undefined))
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('style')
})

describe('mountLumen', () => {
  it('applies the brand it is given and renders the app with it', async () => {
    await act(async () => mountLumen({ brand: testBrand }))

    expect(document.title).toBe('Fieldnotes')
    expect(document.documentElement.style.getPropertyValue('--color-accent')).toBe('#1d4ed8')
    expect(screen.getByRole('status')).toHaveTextContent('Loading Fieldnotes…')
  })

  it('refuses a bad brand, naming each bad field, and shows nothing', () => {
    const bad = { ...testBrand, name: ' ', colours: { ...testBrand.colours, accent: 'teal' } }

    expect(() => mountLumen({ brand: bad })).toThrow("The instance's brand is invalid: name is empty; colours.accent must be a 6-digit hex colour")
    expect(document.title).toBe('Not started')
    expect(document.getElementById('root')).toBeEmptyDOMElement()
  })

  it('refuses a bad screen or panel, naming it, and shows nothing', () => {
    const Rota = () => null

    expect(() => mountLumen({ brand: testBrand, screens: { siteMap: Rota }, panels: { 'on call': Rota } })).toThrow(/screens has the key "siteMap".*panels has the key "on call"/u)
    // @ts-expect-error text is not a component
    expect(() => mountLumen({ brand: testBrand, screens: { rota: 'Rota' } })).toThrow('screens "rota" is not a component')
    expect(document.title).toBe('Not started')
    expect(document.getElementById('root')).toBeEmptyDOMElement()
  })

  it('says so when the page has no #root element', () => {
    document.body.innerHTML = ''

    expect(() => mountLumen({ brand: testBrand })).toThrow('index.html has no #root element')
  })
})
