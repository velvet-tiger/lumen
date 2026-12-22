import type { ComponentType } from 'react'
import { z } from 'zod'

/**
 * The part of an instance that a person sees first: its name, its mark and
 * its main colours. This is the web's half of the instance contract
 * (ADR-0032). `mountLumen` takes it, and screens read it with `useBrand`.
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

const hexColour = z.string().regex(/^#[0-9a-f]{6}$/iu, 'must be a 6-digit hex colour such as #0f766e')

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
 * Checks an instance's brand and returns it typed. Fails with every bad field
 * named, so a bad edit stops the app at start-up.
 */
export function parseBrand(input: unknown): Brand {
  const result = brandSchema.safeParse(input)

  if (!result.success) {
    const problems = result.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`)

    throw new Error(`The instance's brand is invalid: ${problems.join('; ')}.`)
  }

  return result.data
}
