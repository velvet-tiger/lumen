import { z } from 'zod'

import { ApiRequestError, callApiFor } from './request.ts'

/**
 * The instance's rail sections, as `GET /v1/sections` serves them
 * (`src/server/routes/sections.ts`, VEL-586). The web keeps no list of its
 * own: every section, its icon, what it shows and the landing section come
 * from here.
 */

export const SECTIONS_URL = '/v1/sections'

/**
 * The icon names the web can draw. The server's list is in
 * `src/instance/server/sections.ts`. The web cannot import server code, so a
 * new name must be added here and in `shell/sectionIcons.ts` too. Until then
 * an answer naming it is refused.
 */
export const SECTION_ICON_NAMES = ['book-open', 'boxes', 'folder-kanban', 'server', 'users', 'search', 'settings'] as const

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

/** Where the signed-in screens get the rail. Injected at the app root, so tests can pass their own. */
export interface SectionsSource {
  /** Resolves with the rail, or rejects when it cannot be read. */
  readonly getSections: (signal: AbortSignal) => Promise<ServedSections>
}

/** The source backed by the API. A refusal or a body in another shape rejects. */
export function createApiSectionsSource(): SectionsSource {
  return {
    async getSections(signal: AbortSignal): Promise<ServedSections> {
      const result = await callApiFor({ method: 'GET', url: SECTIONS_URL, signal }, sectionsSchema)

      if (result.kind === 'refused') {
        throw new ApiRequestError(`GET ${SECTIONS_URL} was refused with ${result.status} ${result.error}.`)
      }

      return result.value
    },
  }
}
