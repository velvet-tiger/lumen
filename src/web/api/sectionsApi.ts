import { z } from 'zod'

import { refusalMessage } from './refusalMessages.ts'
import { callApiFor } from './request.ts'

/**
 * The instance's rail sections, as `GET /v1/sections` serves them
 * (`src/server/routes/sections.ts`, VEL-586). The web keeps no list of its
 * own: every section, its icon, what it shows and the landing section come
 * from here.
 */

export const SECTIONS_URL = '/v1/sections'

/**
 * The icon names the web can draw. The server's list is in
 * `src/server/instance/sections.ts`. The web cannot import server code, so a
 * new name must be added here and in `shell/sectionIcons.ts` too. Until then
 * an answer naming it is refused.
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

const slugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)

const showsSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('records'), recordType: z.string().min(1), homeWorkspace: slugSchema.nullable() }).strict(),
  z.object({ kind: z.literal('search') }).strict(),
  z.object({ kind: z.literal('settings') }).strict(),
])

const sectionSchema = z
  .object({
    slug: slugSchema,
    label: z.string().min(1),
    icon: z.enum(SECTION_ICON_NAMES),
    shows: showsSchema,
  })
  .strict()

/** The rules the screens rely on: unique slugs, a landing section that exists, one settings section, at most one search section. */
const sectionsSchema = z
  .object({
    sections: z.array(sectionSchema).min(1).readonly(),
    landingSection: slugSchema,
  })
  .strict()
  .superRefine((answer, context) => {
    const slugs = answer.sections.map((section) => section.slug)

    if (new Set(slugs).size !== slugs.length) {
      context.addIssue({ code: 'custom', path: ['sections'], message: 'Section slugs must be unique' })
    }

    if (!slugs.includes(answer.landingSection)) {
      context.addIssue({ code: 'custom', path: ['landingSection'], message: 'The landing section must be one of the sections' })
    }

    if (answer.sections.filter((section) => section.shows.kind === 'settings').length !== 1) {
      context.addIssue({ code: 'custom', path: ['sections'], message: 'There must be exactly one settings section' })
    }

    if (answer.sections.filter((section) => section.shows.kind === 'search').length > 1) {
      context.addIssue({ code: 'custom', path: ['sections'], message: 'There must be at most one search section' })
    }
  })

export type ServedSection = Readonly<z.infer<typeof sectionSchema>>
export type SectionShows = ServedSection['shows']
export type ServedSections = Readonly<z.infer<typeof sectionsSchema>>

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
