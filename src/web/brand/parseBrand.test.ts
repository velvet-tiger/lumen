import { describe, expect, it } from 'vitest'

import { parseBrand } from './brand.ts'

const Mark = () => null

const valid = {
  name: 'Acme Notes',
  colours: { accent: '#123456', accentHover: '#0b2a4d', accentFg: '#ffffff' },
  Mark,
}

describe('parseBrand', () => {
  it('returns a valid brand with its name trimmed', () => {
    expect(parseBrand({ ...valid, name: '  Acme Notes  ' }).name).toBe('Acme Notes')
  })

  it.each([
    ['an empty name', { name: '   ' }, 'name is empty'],
    ['a colour that is not hex', { colours: { ...valid.colours, accent: 'teal' } }, 'colours.accent must be a 6-digit hex colour'],
    ['a three-digit hex colour', { colours: { ...valid.colours, accentFg: '#fff' } }, 'colours.accentFg must be a 6-digit hex colour'],
    ['a mark that is not a component', { Mark: 'svg' }, 'Mark must be a component'],
  ])('refuses %s and names the field', (_case, change, message) => {
    expect(() => parseBrand({ ...valid, ...change })).toThrow(message)
  })

  it('refuses a brand with no colours and names the missing field', () => {
    expect(() => parseBrand({ name: 'Acme Notes', Mark })).toThrow('colours is not set')
  })
})
