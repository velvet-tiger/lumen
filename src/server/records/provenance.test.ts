import { describe, expect, it } from 'vitest'

import { AUDIT_SURFACES } from '../audit/events.ts'
import { hasRequiredProvenance, missingProvenanceIssues, provenanceRequired, revisionSourcesSchema, revisionSummarySchema } from './provenance.ts'

describe('provenanceRequired', () => {
  it('is true for MCP only', () => {
    expect(AUDIT_SURFACES.filter(provenanceRequired)).toEqual(['mcp'])
  })
})

describe('hasRequiredProvenance', () => {
  it('needs a summary and at least one source from MCP', () => {
    expect(hasRequiredProvenance('mcp', {})).toBe(false)
    expect(hasRequiredProvenance('mcp', { summary: 'Adds the vendor' })).toBe(false)
    expect(hasRequiredProvenance('mcp', { summary: 'Adds the vendor', sources: [] })).toBe(false)
    expect(hasRequiredProvenance('mcp', { sources: ['LIT-21'] })).toBe(false)
    expect(hasRequiredProvenance('mcp', { summary: 'Adds the vendor', sources: ['LIT-21'] })).toBe(true)
  })

  it('needs nothing from the UI, the API or the command line', () => {
    for (const surface of ['ui', 'api', 'cli'] as const) {
      expect(hasRequiredProvenance(surface, {})).toBe(true)
    }
  })
})

describe('the summary and sources rules', () => {
  it('trims a summary and keeps it to 500 visible characters', () => {
    expect(revisionSummarySchema.parse('  Fixes the renewal date  ')).toBe('Fixes the renewal date')
    expect(revisionSummarySchema.safeParse('x'.repeat(500)).success).toBe(true)
    expect(revisionSummarySchema.safeParse('x'.repeat(501)).success).toBe(false)
    expect(revisionSummarySchema.safeParse('  ').success).toBe(false)
    expect(revisionSummarySchema.safeParse('two\nlines').success).toBe(false)
    expect(revisionSummarySchema.safeParse('zero​width').success).toBe(false)
  })

  it('takes at most 20 sources of 1 to 2,000 characters', () => {
    expect(revisionSourcesSchema.parse([' https://example.com/a ', 'docs/plans/plan.md'])).toEqual(['https://example.com/a', 'docs/plans/plan.md'])
    expect(revisionSourcesSchema.safeParse(Array.from({ length: 21 }, () => 'LIT-1')).success).toBe(false)
    expect(revisionSourcesSchema.safeParse(['x'.repeat(2001)]).success).toBe(false)
    expect(revisionSourcesSchema.safeParse(['']).success).toBe(false)
  })
})

describe('missingProvenanceIssues', () => {
  it('names each field an MCP write left out, and nothing for other surfaces', () => {
    const paths = (issues: readonly { readonly path: string }[]) => issues.map((issue) => issue.path)

    expect(paths(missingProvenanceIssues('mcp', {}))).toEqual(['summary', 'sources'])
    expect(paths(missingProvenanceIssues('mcp', { summary: 'Moves the page' }))).toEqual(['sources'])
    expect(paths(missingProvenanceIssues('mcp', { sources: ['LIT-21'] }))).toEqual(['summary'])
    expect(missingProvenanceIssues('mcp', { summary: 'Moves the page', sources: ['LIT-21'] })).toEqual([])
    expect(missingProvenanceIssues('ui', {})).toEqual([])
  })

  it('counts a summary or source of spaces only as left out, from MCP only (LIT-39)', () => {
    const paths = (issues: readonly { readonly path: string }[]) => issues.map((issue) => issue.path)

    expect(paths(missingProvenanceIssues('mcp', { summary: '   ', sources: ['LIT-39', ' '] }))).toEqual(['summary', 'sources.1'])
    expect(missingProvenanceIssues('api', { summary: '   ', sources: [' '] })).toEqual([])
  })
})
