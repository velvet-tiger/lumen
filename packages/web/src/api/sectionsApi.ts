import { z } from 'zod'

import { refusalMessage } from './refusalMessages.ts'
import { callApiFor } from './request.ts'

/**
 * The instance's rail, as `GET /v1/sections` serves it
 * (`packages/server/src/routes/sections.ts`, VEL-586). The web keeps no list of its
 * own: every entry, its icon, what it shows and the landing section come from
 * here. An entry is a section, or a group of records sections (no icon).
 */

export const SECTIONS_URL = '/v1/sections'

/**
 * The icon names the web can draw. The server's list is in
 * `packages/server/src/instance/sections.ts`. The web cannot import server code, so a
 * new name must be added here and in `shell/sectionIcons.ts` too. Until then
 * an answer naming it is refused.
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

const slugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)

const recordsShowsSchema = z.object({ kind: z.literal('records'), recordType: z.string().min(1) }).strict()

const showsSchema = z.discriminatedUnion('kind', [
  recordsShowsSchema,
  z.object({ kind: z.literal('search') }).strict(),
  z.object({ kind: z.literal('settings') }).strict(),
  z.object({ kind: z.literal('activity') }).strict(),
  // A screen of the instance's own, by its key (ADR-0034).
  z.object({ kind: z.literal('screen'), screen: slugSchema }).strict(),
])

const sectionFields = {
  slug: slugSchema,
  label: z.string().min(1),
  icon: z.enum(SECTION_ICON_NAMES),
}

const sectionSchema = z.object({ ...sectionFields, shows: showsSchema }).strict()

/** A group holds records sections only, as the server's rail check requires. */
const groupSchema = z
  .object({
    slug: slugSchema,
    label: z.string().min(1),
    sections: z.array(z.object({ ...sectionFields, shows: recordsShowsSchema }).strict()).min(1).readonly(),
  })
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

/** The rules the screens rely on: unique slugs, a landing section that exists, one settings section, at most one search section. */
const sectionsSchema = z
  .object({
    sections: z.array(railEntrySchema).min(1).readonly(),
    landingSection: slugSchema,
    /** The names of the outside systems the instance can point at, such as `kelpie` (VEL-763). Left out: none. */
    externalRefProviders: z.array(z.string().min(1)).readonly().optional(),
    /** The keys of the instance's own panels that a type's layout places (ADR-0034). Left out: none. */
    panels: z.array(slugSchema).readonly().optional(),
  })
  .strict()
  .superRefine((answer, context) => {
    const slugs = answer.sections.flatMap((entry) => ('sections' in entry ? [entry.slug, ...entry.sections.map((section) => section.slug)] : [entry.slug]))

    if (new Set(slugs).size !== slugs.length) {
      context.addIssue({ code: 'custom', path: ['sections'], message: 'Section slugs must be unique' })
    }

    const sections = servedSectionsOf(answer.sections)

    if (!sections.some((section) => section.slug === answer.landingSection)) {
      context.addIssue({ code: 'custom', path: ['landingSection'], message: 'The landing section must be one of the sections' })
    }

    if (sections.filter((section) => section.shows.kind === 'settings').length !== 1) {
      context.addIssue({ code: 'custom', path: ['sections'], message: 'There must be exactly one settings section' })
    }

    if (sections.filter((section) => section.shows.kind === 'search').length > 1) {
      context.addIssue({ code: 'custom', path: ['sections'], message: 'There must be at most one search section' })
    }
  })

export type ServedSection = Readonly<z.infer<typeof sectionSchema>>
export type ServedGroup = Readonly<z.infer<typeof groupSchema>>
export type ServedRailEntry = ServedSection | ServedGroup
export type SectionShows = ServedSection['shows']
export type ServedSections = Readonly<z.infer<typeof sectionsSchema>>

/** Every section of a served rail in rail order, a group's sections in the group's place. */
function servedSectionsOf(entries: readonly ServedRailEntry[]): readonly ServedSection[] {
  return entries.flatMap((entry): readonly ServedSection[] => ('sections' in entry ? entry.sections : [entry]))
}

/** Thrown when a rail is not in the shape the screens need. */
export class SectionsParseError extends Error {
  override readonly name = 'SectionsParseError'
}

/**
 * Checks an untrusted value and returns it as a rail, or throws with every
 * problem named. Server tests run the live `/v1/sections` answer through it,
 * so a rail the web would refuse fails there first.
 */
export function parseServedSections(input: unknown): ServedSections {
  const parsed = sectionsSchema.safeParse(input)

  if (!parsed.success) {
    throw new SectionsParseError(`The rail sections are not in the expected shape: ${z.prettifyError(parsed.error)}`)
  }

  return parsed.data
}

/**
 * Thrown when the API refuses the rail. The message is the one a person
 * reads; `code` lets the screen act on a refusal such as `unauthenticated`.
 */
export class SectionsRefusedError extends Error {
  override readonly name = 'SectionsRefusedError'
  readonly status: number
  readonly code: string

  constructor(status: number, code: string) {
    super(refusalMessage(code))
    this.status = status
    this.code = code
  }
}

/** Where the signed-in screens get the rail. Injected at the app root, so tests can pass their own. */
export interface SectionsSource {
  /** Resolves with the rail, or rejects when it cannot be read. */
  readonly getSections: (signal: AbortSignal) => Promise<ServedSections>
}

/** The source backed by the API. A refusal rejects with `SectionsRefusedError`; a body in another shape rejects too. */
export function createApiSectionsSource(): SectionsSource {
  return {
    async getSections(signal: AbortSignal): Promise<ServedSections> {
      const result = await callApiFor({ method: 'GET', url: SECTIONS_URL, signal }, sectionsSchema)

      if (result.kind === 'refused') {
        throw new SectionsRefusedError(result.status, result.error)
      }

      return result.value
    },
  }
}
