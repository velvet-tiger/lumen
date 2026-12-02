import { z } from 'zod'

import { TAG_NAME_MAX_CHARACTERS } from '../../server/db/schema/tags.ts'
import { WORKSPACE_SLUG_PATTERN } from '../../server/db/schema/workspaces.ts'
import { visibleNameSchema } from '../../server/records/textRules.ts'

/**
 * The server's slice of the instance contract (ADR-0020): the workspaces
 * `make seed` creates, the one that holds every Person, the starter tags and
 * the contracting entities. Core server code reads these and never names
 * them itself.
 *
 * This file holds plain values only, so core record types can read it
 * without an import cycle. The record types an instance registers are in
 * `recordTypes.ts`, beside it.
 */
export type ServerInstanceSettings = {
  /** Created by `make seed` when missing, matched by slug. */
  readonly seedWorkspaces: readonly SeedWorkspace[]
  /** The seeded workspace that holds every Person record (ADR-0007). */
  readonly personDirectory: SeedWorkspace
  /** Created in every seeded workspace by `make seed`, matched by name ignoring case. */
  readonly starterTags: readonly string[]
  readonly contractingEntities: ContractingEntities
}

export type SeedWorkspace = {
  readonly slug: string
  readonly name: string
}

/** The legal entities a Vendor contract or a policy Page names, with the help text on those fields. */
export type ContractingEntities = {
  readonly values: readonly [string, ...string[]]
  /** On the Vendor's `contractingEntity` field. */
  readonly vendorFieldDescription: string
  /** On the Page's `appliesTo` field. */
  readonly pageFieldDescription: string
}

const FILE = 'src/instance/server/settings.ts'
const NAME_MAX_CHARACTERS = 100
/** The routes refuse a longer slug, so a longer seeded one could never be reached. */
const SLUG_MAX_CHARACTERS = 100
const DESCRIPTION_MAX_CHARACTERS = 300

/** Words for a missing or wrongly typed value. Any other issue, such as an unknown key, keeps Zod's own message. */
const notSet = (issue: { readonly code?: string; readonly input: unknown }): string | undefined => {
  if (issue.code !== 'invalid_type') {
    return undefined
  }

  return issue.input === undefined ? 'is not set' : 'has the wrong type'
}

const text = (max: number) => z.string({ error: notSet }).trim().min(1, 'is empty').max(max, `is longer than ${max} characters`)

const slug = z
  .string({ error: notSet })
  .regex(new RegExp(WORKSPACE_SLUG_PATTERN, 'u'), 'must be lower-case letters, digits and single hyphens')
  .max(SLUG_MAX_CHARACTERS, `is longer than ${SLUG_MAX_CHARACTERS} characters`)

/** Entity values are stored in record fields, so they follow the same rule as a slug. */
const entityValue = z.string({ error: notSet }).regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/u, 'must be lower-case letters, digits and single underscores')

const inputSchema = z
  .object({
    seedWorkspaces: z.array(z.object({ slug, name: text(NAME_MAX_CHARACTERS) }).strict(), { error: notSet }).min(1, 'is empty'),
    personDirectorySlug: slug,
    // The tag service's own rule, so a starter tag is stored exactly as a person would type it.
    starterTags: z.array(visibleNameSchema(TAG_NAME_MAX_CHARACTERS), { error: notSet }),
    contractingEntities: z.object(
      {
        values: z.tuple([entityValue], entityValue, { error: notSet }),
        vendorFieldDescription: text(DESCRIPTION_MAX_CHARACTERS),
        pageFieldDescription: text(DESCRIPTION_MAX_CHARACTERS),
      },
      { error: notSet },
    ).strict(),
  })
  .strict()
  .superRefine((input, context) => {
    const duplicate = (values: readonly string[]): string | undefined => values.find((value, index) => values.indexOf(value) !== index)

    const slugs = input.seedWorkspaces.map((seed) => seed.slug)
    const repeatedSlug = duplicate(slugs)

    if (repeatedSlug !== undefined) {
      context.addIssue({ code: 'custom', path: ['seedWorkspaces'], message: `names "${repeatedSlug}" twice`, input: input.seedWorkspaces })
    }

    if (!slugs.includes(input.personDirectorySlug)) {
      context.addIssue({ code: 'custom', path: ['personDirectorySlug'], message: 'must be the slug of a seeded workspace', input: input.personDirectorySlug })
    }

    // The database matches a tag's name ignoring case, so two that differ only in case are the same tag.
    const repeatedTag = duplicate(input.starterTags.map((tag) => tag.toLocaleLowerCase('en-AU')))

    if (repeatedTag !== undefined) {
      context.addIssue({ code: 'custom', path: ['starterTags'], message: `names "${repeatedTag}" twice`, input: input.starterTags })
    }

    const repeatedEntity = duplicate(input.contractingEntities.values)

    if (repeatedEntity !== undefined) {
      context.addIssue({ code: 'custom', path: ['contractingEntities', 'values'], message: `names "${repeatedEntity}" twice`, input: input.contractingEntities.values })
    }
  })

/**
 * Checks an instance's server settings and returns them typed. Fails with the
 * file and every bad field named, so a bad edit stops the server, `make seed`
 * and `make member` at start-up. Other commands and the worker never load it.
 */
export function parseServerInstanceSettings(input: unknown): ServerInstanceSettings {
  const result = inputSchema.safeParse(input)

  if (!result.success) {
    const problems = result.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`)

    throw new Error(`The server settings in ${FILE} are invalid: ${problems.join('; ')}.`)
  }

  const { personDirectorySlug, ...settings } = result.data
  const personDirectory = settings.seedWorkspaces.find((seed) => seed.slug === personDirectorySlug)

  // The refinement above makes this unreachable. Kept so the type needs no cast.
  if (personDirectory === undefined) {
    throw new Error(`The server settings in ${FILE} are invalid: personDirectorySlug must be the slug of a seeded workspace.`)
  }

  return { ...settings, personDirectory }
}

/**
 * Literad's instance (plan §3, decisions 2 and 34). Company holds every
 * Person. Literad and Nextrad are separate legal entities with no parent.
 */
export const serverInstance: ServerInstanceSettings = parseServerInstanceSettings({
  seedWorkspaces: [
    { slug: 'company', name: 'Company' },
    { slug: 'nextrad', name: 'Nextrad' },
    { slug: 'literad', name: 'Literad' },
  ],
  personDirectorySlug: 'company',
  starterTags: ['HR', 'IT', 'Software engineering', 'Finance', 'Legal', 'Clinical operations', 'Sales and marketing'],
  contractingEntities: {
    values: ['literad', 'nextrad', 'both'],
    vendorFieldDescription: 'Literad and Nextrad are separate legal entities. Both means each holds a contract.',
    pageFieldDescription: 'For a policy: the legal entity it binds. Literad and Nextrad are separate entities.',
  },
})
