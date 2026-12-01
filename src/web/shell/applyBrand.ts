import type { Brand } from '../../instance/brand.ts'

/** A CSS custom property and its value, as `style.setProperty` takes them. */
export type CssProperty = readonly [name: string, value: string]

/**
 * The token overrides for an instance's colours. Each name is a token declared
 * in the `@theme` block of `src/web/styles.css`, so Tailwind's utilities follow.
 */
export function brandCssProperties(colours: Brand['colours']): readonly CssProperty[] {
  return [
    ['--color-accent', colours.accent],
    ['--color-accent-hover', colours.accentHover],
    ['--color-accent-fg', colours.accentFg],
  ]
}

/**
 * Sets the instance's name as the page title and its colours on the root
 * element. Called once at start-up, before the first render, so the first
 * screen already has the instance's colours.
 */
export function applyBrand(brand: Brand, root: HTMLElement, doc: Document): void {
  doc.title = brand.name

  for (const [name, value] of brandCssProperties(brand.colours)) {
    root.style.setProperty(name, value)
  }
}
