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

/** True when a write from `surface` with this provenance may go ahead. Pure. */
export function hasRequiredProvenance(surface: AuditSurface, provenance: Provenance): boolean {
  if (!provenanceRequired(surface)) {
    return true
  }

  return provenance.summary !== undefined && provenance.sources !== undefined && provenance.sources.length > 0
}

/**
 * What a write from a surface that needs provenance left out, one issue per
 * field: `summary`, `sources`, or both. Empty when nothing is missing, or
 * the surface needs nothing. Every write that can be refused as
 * `provenance_required` reports it this way. Pure.
 */
export function missingProvenanceIssues(surface: AuditSurface, provenance: Provenance): readonly RecordIssue[] {
  if (hasRequiredProvenance(surface, provenance)) {
    return []
  }

  const issues: RecordIssue[] = []

  if (provenance.summary === undefined) {
    issues.push({ path: 'summary', message: 'Say what this change does' })
  }

  if (provenance.sources === undefined || provenance.sources.length === 0) {
    issues.push({ path: 'sources', message: 'Cite at least one source: a URL, a file path or a ticket id' })
  }

  return issues
}
