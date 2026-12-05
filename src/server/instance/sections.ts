import { z } from 'zod'

import { firstRepeated, notSet, slugSchema, visibleName } from './schemaRules.ts'

/**
 * The shape of an instance's rail sections and their check (plan §7.1,
 * ADR-0020). An instance supplies its rail in `src/instance/server/sections.ts`.
 * The parser stays in core so a test can parse another rail without loading
 * the adopter's file.
 */

/**
 * Icon names. The web maps each one to a Lucide icon in
 * `src/web/shell/sectionIcons.ts`, and its own copy of this list is in
 * `src/web/api/sectionsApi.ts`. A section naming any other icon is refused.
 */
export const SECTION_ICON_NAMES = [
  'book-open',
  'boxes',
  'folder-kanban',
  'server',
  'users',
  'search',
  'settings',
  'scale',
  'list-checks',
  'shield-check',
  'file-check',
] as const

export type SectionIconName = (typeof SECTION_ICON_NAMES)[number]

export type InstanceSection = {
  readonly slug: string
  readonly label: string
  readonly icon: SectionIconName
  readonly shows:
    | { readonly kind: 'records'; readonly recordType: string }
    | { readonly kind: 'search' }
    | { readonly kind: 'settings' }
}

export type InstanceSections = {
  readonly sections: readonly InstanceSection[]
  /** The slug of the section a person lands on when they open a workspace. */
  readonly landingSection: string
}

/** The file an instance writes its rail in, named in every refusal. */
const FILE = 'src/instance/server/sections.ts'
const LABEL_MAX_CHARACTERS = 40
/** A slug is a URL segment, so it keeps the route limit that workspace slugs use. */
const SLUG_MAX_CHARACTERS = 100
/**
 * `new` is reserved. A section URL must never read as the create screen, and a
 * fixed route may need the word later. Routes put it after the section slug, so
 * nothing clashes today. Kept here so the server does not import web code.
 */
const RESERVED_SLUG = 'new'

const slug = slugSchema(SLUG_MAX_CHARACTERS)

const sectionSlug = slug.refine((value) => value !== RESERVED_SLUG, `must not be "${RESERVED_SLUG}", which is reserved`)

const iconName = z.enum(SECTION_ICON_NAMES, {
  error: (issue) => (issue.input === undefined ? 'is not set' : `must be one of ${SECTION_ICON_NAMES.join(', ')}`),
})

const shows = z.discriminatedUnion(
  'kind',
  [
    z.object({ kind: z.literal('records'), recordType: z.string({ error: notSet }).min(1, 'is empty') }).strict(),
    z.object({ kind: z.literal('search') }).strict(),
    z.object({ kind: z.literal('settings') }).strict(),
  ],
  { error: (issue) => (issue.input === undefined ? 'is not set' : 'must be one of the kinds records, search or settings') },
)

const sectionSchema = z
  .object(
    {
      slug: sectionSlug,
      label: visibleName(LABEL_MAX_CHARACTERS),
      icon: iconName,
      shows,
    },
    { error: notSet },
  )
  .strict()

const inputSchema = z
  .object({
    sections: z.array(sectionSchema, { error: notSet }).min(1, 'is empty'),
    landingSection: slug,
  })
  .strict()

/**
 * Rules that need the whole rail or the record types the instance registers.
 * Built per call, because the caller supplies the record type names.
 */
function sectionsSchemaFor(recordTypeNames: readonly string[]) {
  return inputSchema.superRefine((input, context) => {
    const slugs = input.sections.map((section) => section.slug)
    const repeatedSlug = firstRepeated(slugs)

    if (repeatedSlug !== undefined) {
      context.addIssue({ code: 'custom', path: ['sections'], message: `names "${repeatedSlug}" twice`, input: input.sections })
    }

    if (!slugs.includes(input.landingSection)) {
      context.addIssue({ code: 'custom', path: ['landingSection'], message: 'must be the slug of one of the sections', input: input.landingSection })
    }

    input.sections.forEach((section, index) => {
      if (section.shows.kind === 'records' && !recordTypeNames.includes(section.shows.recordType)) {
        context.addIssue({
          code: 'custom',
          path: ['sections', index, 'shows', 'recordType'],
          message: `names a record type the instance does not register: "${section.shows.recordType}"`,
          input: section.shows.recordType,
        })
      }
    })

    const listedTypes = input.sections.flatMap((section) => (section.shows.kind === 'records' ? [section.shows.recordType] : []))
    const repeatedType = firstRepeated(listedTypes)

    if (repeatedType !== undefined) {
      context.addIssue({ code: 'custom', path: ['sections'], message: `lists the record type "${repeatedType}" in two sections`, input: listedTypes })
    }

    // Members and invitations are managed in the settings section, so there must be exactly one.
    const settingsCount = input.sections.filter((section) => section.shows.kind === 'settings').length

    if (settingsCount !== 1) {
      context.addIssue({
        code: 'custom',
        path: ['sections'],
        message: 'must have exactly one section whose shows.kind is "settings", where members and invitations are managed',
        input: settingsCount,
      })
    }

    const searchCount = input.sections.filter((section) => section.shows.kind === 'search').length

    if (searchCount > 1) {
      context.addIssue({ code: 'custom', path: ['sections'], message: 'must have at most one section whose shows.kind is "search"', input: searchCount })
    }
  })
}

/**
 * Checks an instance's rail sections against the record types it registers and
 * returns them typed. Fails with the file and every bad field named, so a bad
 * edit stops the server at start-up.
 */
export function parseInstanceSections(input: unknown, context: { readonly recordTypeNames: readonly string[] }): InstanceSections {
  const result = sectionsSchemaFor(context.recordTypeNames).safeParse(input)

  if (!result.success) {
    const problems = result.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`)

    throw new Error(`The rail sections in ${FILE} are invalid: ${problems.join('; ')}.`)
  }

  return result.data
}
