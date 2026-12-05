import { z } from 'zod'

import { CONTRACTING_ENTITY_KEY_MAX_CHARACTERS, CONTRACTING_ENTITY_KEY_PATTERN, CONTRACTING_ENTITY_NAME_MAX_CHARACTERS } from '../db/schema/contractingEntities.ts'
import { TAG_NAME_MAX_CHARACTERS } from '../db/schema/tags.ts'
import { firstRepeated, notSet, slugSchema, visibleName } from './schemaRules.ts'

/**
 * The server's slice of the instance contract (ADR-0020): the workspaces
 * `make seed` creates, the one that holds every Person, the starter tags, the
 * starter contracting entities and how `make seed` converts the values
 * records held before contracting entities became data (ADR-0025). Core owns
 * the shape and the parser. An instance
 * supplies the values in `src/instance/server/settings.ts`, and core server
 * code reads them from there and never names them itself.
 *
 * The parser stays here so a test can parse another instance's values without
 * loading the adopter's file.
 */
export type ServerInstanceSettings = {
  /** Created by `make seed` when missing, matched by slug. */
  readonly seedWorkspaces: readonly SeedWorkspace[]
  /** The seeded workspace that holds every Person record (ADR-0007). */
  readonly personDirectory: SeedWorkspace
  /** Created in every seeded workspace by `make seed`, matched by name ignoring case. */
  readonly starterTags: readonly string[]
  /** Created by `make seed` when missing, matched by key. An existing entry is never renamed (ADR-0025). */
  readonly starterContractingEntities: readonly StarterContractingEntity[]
  /**
   * The keys each value a record held before ADR-0025 becomes, such as
   * `both` to two keys. `make seed` converts records with it. Every key is a
   * starter key.
   */
  readonly legacyContractingEntities: Readonly<Record<string, readonly [string, ...string[]]>>
}

export type SeedWorkspace = {
  readonly slug: string
  readonly name: string
}

/** A contracting entity `make seed` creates. The key is what record fields store. */
export type StarterContractingEntity = {
  readonly key: string
  readonly name: string
}

/** The file an instance writes its values in, named in every refusal. */
const FILE = 'src/instance/server/settings.ts'
const NAME_MAX_CHARACTERS = 100
/** The routes refuse a longer slug, so a longer seeded one could never be reached. */
const SLUG_MAX_CHARACTERS = 100

const slug = slugSchema(SLUG_MAX_CHARACTERS)

/** Entity keys are stored in record fields, so they follow the table's rule. */
const entityKey = z
  .string({ error: notSet })
  .regex(new RegExp(CONTRACTING_ENTITY_KEY_PATTERN, 'u'), 'must be lower-case letters, digits and single underscores')
  .max(CONTRACTING_ENTITY_KEY_MAX_CHARACTERS, `is longer than ${CONTRACTING_ENTITY_KEY_MAX_CHARACTERS} characters`)

const inputSchema = z
  .object({
    // A seeded name is shown in the UI, so it follows the visible-name rule.
    seedWorkspaces: z.array(z.object({ slug, name: visibleName(NAME_MAX_CHARACTERS) }).strict(), { error: notSet }).min(1, 'is empty'),
    personDirectorySlug: slug,
    // The tag service's own rule, so a starter tag is stored exactly as a person would type it.
    starterTags: z.array(visibleName(TAG_NAME_MAX_CHARACTERS), { error: notSet }),
    starterContractingEntities: z.array(
      z.object({ key: entityKey, name: visibleName(CONTRACTING_ENTITY_NAME_MAX_CHARACTERS) }).strict(),
      { error: notSet },
    ),
    // An old value was any text a record held, so the map's keys are not checked against the key rule.
    legacyContractingEntities: z.record(z.string().min(1), z.tuple([entityKey], entityKey, { error: notSet }), { error: notSet }),
  })
  .strict()
  .superRefine((input, context) => {
    const slugs = input.seedWorkspaces.map((seed) => seed.slug)
    const repeatedSlug = firstRepeated(slugs)

    if (repeatedSlug !== undefined) {
      context.addIssue({ code: 'custom', path: ['seedWorkspaces'], message: `names "${repeatedSlug}" twice`, input: input.seedWorkspaces })
    }

    if (!slugs.includes(input.personDirectorySlug)) {
      context.addIssue({ code: 'custom', path: ['personDirectorySlug'], message: 'must be the slug of a seeded workspace', input: input.personDirectorySlug })
    }

    // The database matches a tag's name ignoring case, so two that differ only in case are the same tag.
    const repeatedTag = firstRepeated(input.starterTags.map((tag) => tag.toLocaleLowerCase('en-AU')))

    if (repeatedTag !== undefined) {
      context.addIssue({ code: 'custom', path: ['starterTags'], message: `names "${repeatedTag}" twice`, input: input.starterTags })
    }

    checkContractingEntities(input, context)
  })

type ParsedInput = {
  readonly starterContractingEntities: readonly StarterContractingEntity[]
  readonly legacyContractingEntities: Readonly<Record<string, readonly string[]>>
}

/** Each starter key and name once, ignoring case for names as the table does, and every legacy key a starter key. */
function checkContractingEntities(input: ParsedInput, context: z.RefinementCtx): void {
  const starters = input.starterContractingEntities
  const repeatedKey = firstRepeated(starters.map((entity) => entity.key))

  if (repeatedKey !== undefined) {
    context.addIssue({ code: 'custom', path: ['starterContractingEntities'], message: `names the key "${repeatedKey}" twice`, input: starters })
  }

  const repeatedName = firstRepeated(starters.map((entity) => entity.name.toLocaleLowerCase('en-AU')))

  if (repeatedName !== undefined) {
    context.addIssue({ code: 'custom', path: ['starterContractingEntities'], message: `names "${repeatedName}" twice`, input: starters })
  }

  const starterKeys = new Set(starters.map((entity) => entity.key))

  for (const [oldValue, keys] of Object.entries(input.legacyContractingEntities)) {
    const unknown = keys.find((key) => !starterKeys.has(key))

    if (unknown !== undefined) {
      context.addIssue({ code: 'custom', path: ['legacyContractingEntities', oldValue], message: `names "${unknown}", which is not a starter key`, input: keys })
    }

    const repeated = firstRepeated(keys)

    if (repeated !== undefined) {
      context.addIssue({ code: 'custom', path: ['legacyContractingEntities', oldValue], message: `names "${repeated}" twice`, input: keys })
    }
  }
}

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
