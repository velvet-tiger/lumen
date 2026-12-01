import type { ComponentType } from 'react'
import { z } from 'zod'

import { BrandMark } from './BrandMark.tsx'

/**
 * The part of an instance that a person sees first: its name, its mark and
 * its main colours. Core web code reads this and never names Literad.
 *
 * Only the first slice of the instance contract (VEL-584) lives here. The
 * other values still sit in their core files until VEL-585 and VEL-586.
 */
export type Brand = {
  /** Shown in the shell and used as the page title. */
  readonly name: string
  /** Set as CSS variables on the root element, so every accent utility follows. */
  readonly colours: {
    readonly accent: string
    readonly accentHover: string
    readonly accentFg: string
  }
  /** Drawn beside the name. It must be decorative: the name carries the meaning. */
  readonly Mark: ComponentType
}

const notSet = (issue: { readonly input: unknown }): string =>
  issue.input === undefined ? 'is not set' : 'has the wrong type'

const hexColour = z.string().regex(/^#[0-9a-f]{6}$/iu, 'must be a 6-digit hex colour such as #0e7068')

const brandSchema = z.object({
  name: z.string({ error: notSet }).trim().min(1, 'is empty'),
  colours: z.object(
    {
      accent: hexColour,
      accentHover: hexColour,
      accentFg: hexColour,
    },
    { error: notSet },
  ),
  Mark: z.custom<ComponentType>((value) => typeof value === 'function', 'must be a component'),
})

/**
 * Checks an instance's brand and returns it typed. Fails with the file and
 * every bad field named, so a bad edit stops the app at start-up.
 */
export function parseBrand(input: unknown): Brand {
  const result = brandSchema.safeParse(input)

  if (!result.success) {
    const problems = result.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`)

    throw new Error(`The brand in src/instance/brand.ts is invalid: ${problems.join('; ')}.`)
  }

  return result.data
}

/** Literad's instance: Lumen, its mark and its teal. The values match the defaults in `src/web/styles.css`. */
export const brand: Brand = parseBrand({
  name: 'Lumen',
  colours: {
    accent: '#0e7068',
    accentHover: '#0b5c55',
    accentFg: '#ffffff',
  },
  Mark: BrandMark,
})
