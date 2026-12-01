import { z } from 'zod'

import type { AuditSurface } from '../audit/events.ts'
import { REVISION_SOURCE_MAX_CHARACTERS, REVISION_SOURCES_MAX, REVISION_SUMMARY_MAX_CHARACTERS } from '../db/schema/revisions.ts'
import type { RecordIssue } from './recordRules.ts'
import { hasInvisibleCharacter, INVISIBLE_CHARACTER_MESSAGE } from './textRules.ts'

/**
 * The provenance a write may carry (plan §9.1, ADR-0013): a short summary of
 * the change, and the sources it was based on, such as URLs, file paths or
 * ticket ids. Both go into the revision the write makes.
 *
 * Both are optional from the UI and the REST API. A write from MCP must carry
 * both (decision 63), so an agent's change always says what it did and why.
 */

export { REVISION_SOURCE_MAX_CHARACTERS, REVISION_SOURCES_MAX, REVISION_SUMMARY_MAX_CHARACTERS }

/** A summary, trimmed: 1 to 500 visible characters on one line. */
export const revisionSummarySchema = z
  .string()
  .trim()
  .min(1, { message: 'Write a summary, or leave it out' })
  .max(REVISION_SUMMARY_MAX_CHARACTERS, { message: `Keep the summary to ${REVISION_SUMMARY_MAX_CHARACTERS} characters` })
  .refine((text) => !hasInvisibleCharacter(text), { message: INVISIBLE_CHARACTER_MESSAGE })

/** One source, trimmed: 1 to 2,000 visible characters. */
const sourceSchema = z
  .string()
  .trim()
  .min(1, { message: 'A source cannot be empty' })
  .max(REVISION_SOURCE_MAX_CHARACTERS, { message: `Keep each source to ${REVISION_SOURCE_MAX_CHARACTERS} characters` })
  .refine((text) => !hasInvisibleCharacter(text), { message: INVISIBLE_CHARACTER_MESSAGE })

/** At most 20 sources. */
export const revisionSourcesSchema = z.array(sourceSchema).max(REVISION_SOURCES_MAX, { message: `Cite at most ${REVISION_SOURCES_MAX} sources` })

/** What a write may say about itself. Both may be left out, except from a surface that needs them. */
export interface Provenance {
  readonly summary?: string | undefined
  readonly sources?: readonly string[] | undefined
}

/** The provenance fields every write input takes, for a service's input schema. */
export const provenanceShape = {
  summary: revisionSummarySchema.optional(),
  sources: revisionSourcesSchema.optional(),
} as const

/** True when a write from this surface must carry a summary and at least one source. MCP only (decision 63). Pure. */
export function provenanceRequired(surface: AuditSurface): boolean {
  return surface === 'mcp'
}

/** True for a value a surface that needs provenance would get nothing from: left out, or only spaces. Pure. */
function isBlank(text: string | undefined): boolean {
  return text === undefined || text.trim() === ''
}

/** True when a write from `surface` with this provenance may go ahead. Pure. */
export function hasRequiredProvenance(surface: AuditSurface, provenance: Provenance): boolean {
  return missingProvenanceIssues(surface, provenance).length === 0
}

/**
 * What a write from a surface that needs provenance left out, one issue per
 * field: `summary`, `sources`, or each blank source (`sources.2`). A summary
 * or source of spaces only counts as left out, so the caller is told to give
 * one rather than to leave it out. Empty when nothing is missing, or the
 * surface needs nothing; other surfaces keep the input rules, which refuse a
 * blank as `invalid_input`. Every write that can be refused as
 * `provenance_required` reports it this way, before checking the rest of its
 * input. Pure.
 */
export function missingProvenanceIssues(surface: AuditSurface, provenance: Provenance): readonly RecordIssue[] {
  if (!provenanceRequired(surface)) {
    return []
  }

  const issues: RecordIssue[] = []

  if (isBlank(provenance.summary)) {
    issues.push({ path: 'summary', message: 'Say what this change does' })
  }

  if (provenance.sources === undefined || provenance.sources.length === 0) {
    issues.push({ path: 'sources', message: 'Cite at least one source: a URL, a file path or a ticket id' })
  } else {
    provenance.sources.forEach((source, index) => {
      if (isBlank(source)) {
        issues.push({ path: `sources.${index}`, message: 'Give this source, or leave it out of the list' })
      }
    })
  }

  return issues
}
