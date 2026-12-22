import type { Brand } from '../brand/brand.ts'

/** A neutral brand for tests. No product has this name, so a test cannot pass by matching an adopter's. */
export const testBrand: Brand = {
  name: 'Fieldnotes',
  colours: { accent: '#1d4ed8', accentHover: '#1e3a8a', accentFg: '#ffffff' },
  Mark: () => null,
}
