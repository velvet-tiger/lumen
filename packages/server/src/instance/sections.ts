import { z } from 'zod'

import { InvalidInstanceError } from './invalidInstance.ts'
import { firstRepeated, notSet, slugSchema, visibleName } from './schemaRules.ts'

/**
 * The shape of an instance's rail and its check (plan §7.1, ADR-0020). An
 * instance passes its rail in (ADR-0032).
 *
 * The rail holds entries in rail order. An entry is a section, or a group of
 * records sections. A group is one rail item with no icon and no page of its
 * own. It opens to show its sections as a sub-menu.
 */

/**
 * Icon names. The web maps each one to a Lucide icon in
 * `packages/web/src/shell/sectionIcons.ts`, and its own copy of this list is in
 * `packages/web/src/api/sectionsApi.ts`. A section naming any other icon is refused.
 */
export const SECTION_ICON_NAMES = [
  'book-open',
  'boxes',
  'folder-kanban',
  'server',
  'users',
  'activity',
  'search',
  'settings',
  'scale',
  'list-checks',
  'shield-check',
  'file-check',
  'file-text',
] as const

export type SectionIconName = (typeof SECTION_ICON_NAMES)[number]

/**
 * A section: a list of one record type, the search page, the settings page, the
 * activity feed, or a screen of the instance's own, by the key the app gives
 * `mountLumen` its component under (ADR-0034).
 */
export type InstanceSection = {
  readonly slug: string
  readonly label: string
  readonly icon: SectionIconName
  readonly shows:
    | { readonly kind: 'records'; readonly recordType: string }
    | { readonly kind: 'search' }
    | { readonly kind: 'settings' }
    | { readonly kind: 'activity' }
    | { readonly kind: 'screen'; readonly screen: string }
}

/** A section that lists one record type. A group holds only these. */
export type InstanceRecordsSection = Omit<InstanceSection, 'shows'> & {
  readonly shows: { readonly kind: 'records'; readonly recordType: string }
}

/**
 * A group of records sections, shown as one rail item with a sub-menu. It has
 * no icon and no page of its own, so its slug only identifies it.
 */
export type InstanceGroup = {
  readonly slug: string
  readonly label: string
  readonly sections: readonly InstanceRecordsSection[]
}

/** One entry of the rail: a section, or a group of records sections. */
export type InstanceRailEntry = InstanceSection | InstanceGroup

export type InstanceSections = {
  /** The entries in rail order: the first is at the top. */
  readonly sections: readonly InstanceRailEntry[]
  /** The slug of the section a person lands on when they open a workspace. A group is not a section. */
  readonly landingSection: string
}

/** True for a group. Only a group has a `sections` list. */
export function isInstanceGroup(entry: InstanceRailEntry): entry is InstanceGroup {
  return 'sections' in entry
}

/** Every section of a rail in rail order, a group's sections in the group's place. */
export function sectionsOf(entries: readonly InstanceRailEntry[]): readonly InstanceSection[] {
  return entries.flatMap((entry): readonly InstanceSection[] => (isInstanceGroup(entry) ? entry.sections : [entry]))
}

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

/** A screen's key has the form of a slug, because an app may use one word for both. */
const screenKey = slugSchema(SLUG_MAX_CHARACTERS)

const sectionSlug = slug.refine((value) => value !== RESERVED_SLUG, `must not be "${RESERVED_SLUG}", which is reserved`)

const iconName = z.enum(SECTION_ICON_NAMES, {
  error: (issue) => (issue.input === undefined ? 'is not set' : `must be one of ${SECTION_ICON_NAMES.join(', ')}`),
})

const recordsShows = z
  .object({
    kind: z.literal('records', { error: 'must be records, because a group holds records sections only' }),
    recordType: z.string({ error: notSet }).min(1, 'is empty'),
  })
  .strict()

const shows = z.discriminatedUnion(
  'kind',
  [
    recordsShows,
    z.object({ kind: z.literal('search') }).strict(),
    z.object({ kind: z.literal('settings') }).strict(),
    z.object({ kind: z.literal('activity') }).strict(),
    z.object({ kind: z.literal('screen'), screen: screenKey }).strict(),
  ],
  { error: (issue) => (issue.input === undefined ? 'is not set' : 'must be one of the kinds records, search, settings, activity or screen') },
)

const sectionFields = {
  slug: sectionSlug,
  label: visibleName(LABEL_MAX_CHARACTERS),
  icon: iconName,
}

const sectionSchema = z.object({ ...sectionFields, shows }, { error: notSet }).strict()

const groupSectionSchema = z.object({ ...sectionFields, shows: recordsShows }, { error: notSet }).strict()

const groupSchema = z
  .object(
    {
      slug,
      label: visibleName(LABEL_MAX_CHARACTERS),
      sections: z.array(groupSectionSchema, { error: notSet }).min(1, 'is empty'),
    },
    { error: notSet },
  )
  .strict()

function isGroupShape(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'sections' in value
}

/**
 * Picks the schema from the entry's shape, because a group is the only entry
 * with a `sections` list. A union would report only "Invalid input", so each
 * schema reports its own problems, with their paths.
 */
const railEntrySchema = z.unknown().transform((value, context) => {
  const result = isGroupShape(value) ? groupSchema.safeParse(value) : sectionSchema.safeParse(value)

  if (result.success) {
    return result.data
  }

  for (const issue of result.error.issues) {
    context.addIssue({ code: 'custom', path: issue.path, message: issue.message, input: issue.input })
  }

  return z.NEVER
})

const inputSchema = z
  .object({
    sections: z.array(railEntrySchema, { error: notSet }).min(1, 'is empty'),
    landingSection: slug,
  })
  .strict()

/** A section with the path that names it in a refusal, such as `sections.2.sections.0`. */
type SectionWithPath = { readonly section: InstanceSection; readonly path: readonly (string | number)[] }

function sectionsWithPaths(entries: readonly InstanceRailEntry[]): readonly SectionWithPath[] {
  return entries.flatMap((entry, index): readonly SectionWithPath[] =>
    isInstanceGroup(entry)
      ? entry.sections.map((section, childIndex) => ({ section, path: ['sections', index, 'sections', childIndex] }))
      : [{ section: entry, path: ['sections', index] }],
  )
}

/**
 * Rules that need the whole rail or the record types the instance registers.
 * Built per call, because the caller supplies the record type names.
 */
function sectionsSchemaFor(recordTypeNames: readonly string[]) {
  return inputSchema.superRefine((input, context) => {
    const slugs = input.sections.flatMap((entry) => (isInstanceGroup(entry) ? [entry.slug, ...entry.sections.map((section) => section.slug)] : [entry.slug]))
    const repeatedSlug = firstRepeated(slugs)

    if (repeatedSlug !== undefined) {
      context.addIssue({ code: 'custom', path: ['sections'], message: `names "${repeatedSlug}" twice`, input: input.sections })
    }

    const sections = sectionsOf(input.sections)

    // A group is not a section, so a group's slug cannot be the landing section.
    if (!sections.some((section) => section.slug === input.landingSection)) {
      context.addIssue({ code: 'custom', path: ['landingSection'], message: 'must be the slug of one of the sections', input: input.landingSection })
    }

    for (const { section, path } of sectionsWithPaths(input.sections)) {
      if (section.shows.kind === 'records' && !recordTypeNames.includes(section.shows.recordType)) {
        context.addIssue({
          code: 'custom',
          path: [...path, 'shows', 'recordType'],
          message: `names a record type the instance does not register: "${section.shows.recordType}"`,
          input: section.shows.recordType,
        })
      }
    }

    const listedTypes = sections.flatMap((section) => (section.shows.kind === 'records' ? [section.shows.recordType] : []))
    const repeatedType = firstRepeated(listedTypes)

    if (repeatedType !== undefined) {
      context.addIssue({ code: 'custom', path: ['sections'], message: `lists the record type "${repeatedType}" in two sections`, input: listedTypes })
    }

    const screens = sections.flatMap((section) => (section.shows.kind === 'screen' ? [section.shows.screen] : []))
    const repeatedScreen = firstRepeated(screens)

    if (repeatedScreen !== undefined) {
      context.addIssue({ code: 'custom', path: ['sections'], message: `shows the screen "${repeatedScreen}" in two sections`, input: screens })
    }

    // Members and invitations are managed in the settings section, so there must be exactly one.
    const settingsCount = sections.filter((section) => section.shows.kind === 'settings').length

    if (settingsCount !== 1) {
      context.addIssue({
        code: 'custom',
        path: ['sections'],
        message: 'must have exactly one section whose shows.kind is "settings", where members and invitations are managed',
        input: settingsCount,
      })
    }

    const searchCount = sections.filter((section) => section.shows.kind === 'search').length

    if (searchCount > 1) {
      context.addIssue({ code: 'custom', path: ['sections'], message: 'must have at most one section whose shows.kind is "search"', input: searchCount })
    }
  })
}

/**
 * Checks an instance's rail against the record types it registers and returns
 * it typed. Throws `InvalidInstanceError` with every bad field named.
 */
export function parseInstanceSections(input: unknown, context: { readonly recordTypeNames: readonly string[] }): InstanceSections {
  const result = sectionsSchemaFor(context.recordTypeNames).safeParse(input)

  if (!result.success) {
    const problems = result.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`)

    throw new InvalidInstanceError(`The instance's sections are invalid: ${problems.join('; ')}.`)
  }

  return result.data
}
