import type { Brand } from '@velvet-tiger/lumen-web'
import { BrandMark } from './BrandMark.tsx'

/** Literad's instance: Lumen, its mark and its teal. The values match the defaults in `packages/web/src/styles.css`. */
export const brand: Brand = {
  name: 'Lumen',
  colours: {
    accent: '#0f766e',
    accentHover: '#115e59',
    accentFg: '#ffffff',
  },
  Mark: BrandMark,
}
