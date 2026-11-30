import type { RevisionSummary } from './recordApi.ts'

/**
 * How a revision's provenance reads on screen (ADR-0013). Pure, so the
 * history panel, the compare view and the conflict notice agree.
 */

const SURFACE_LABELS: ReadonlyMap<string, string> = new Map([
  ['ui', 'Web UI'],
  ['api', 'API'],
  ['mcp', 'MCP'],
  ['cli', 'Command line'],
  ['migration', 'Migration'],
])

/** Where a change came from, in words. An unknown surface shows as it is. */
export function surfaceLabel(surface: string): string {
  return SURFACE_LABELS.get(surface) ?? surface
}

/** Who made a revision: the account's name now, or what kind of actor it was when there is no name. */
export function actorLabel(actor: RevisionSummary['actor']): string {
  if (actor.name !== null) {
    return actor.name
  }

  return actor.kind === 'system' ? 'Lumen' : 'An account that no longer exists'
}

/** True for a source the browser may open as a link: an http or https address. Anything else, such as a file path or a ticket id, shows as text. */
export function isLinkSource(source: string): boolean {
  try {
    const url = new URL(source)

    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch (error: unknown) {
    // Only text that is not an address is expected here.
    if (!(error instanceof TypeError)) {
      throw error
    }

    return false
  }
}

/** What a viewer is told about revisions they cannot see, such as a page's drafts. */
export function hiddenRevisionsLabel(count: number): string {
  return count === 1 ? '1 revision is hidden. Only editors and owners see it.' : `${count} revisions are hidden. Only editors and owners see them.`
}
