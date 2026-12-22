import type { Brand } from '../../web/index.ts'
import { BrandMark } from './BrandMark.tsx'

/** Literad's instance: Lumen, its mark and its teal. The values match the defaults in `src/web/styles.css`. */
export const brand: Brand = {
  name: 'Lumen',
  colours: {
    accent: '#0f766e',
    accentHover: '#115e59',
    accentFg: '#ffffff',
  },
  Mark: BrandMark,
}
