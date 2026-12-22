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

/** Each actor kind in words, for a revision with no account name to show. */
const ACTOR_KIND_LABELS: ReadonlyMap<string, string> = new Map([
  ['account', 'An account that no longer exists'],
  ['api_key', 'An API key'],
  ['oauth_grant', 'A connected app'],
  ['operator', 'Someone at the command line'],
  ['system', 'Lumen'],
])

/** How a credential acting for an account is named after the account. */
const CREDENTIAL_SUFFIXES: ReadonlyMap<string, string> = new Map([
  ['api_key', ' (API key)'],
  ['oauth_grant', ' (connected app)'],
])

/** What each kind of credential is called in "via …". */
const CREDENTIAL_NOUNS: Readonly<Record<'api_key' | 'oauth_grant', string>> = { api_key: 'key', oauth_grant: 'MCP client' }

/** The API key or MCP client a revision was made through, in words: its name now, or that it was deleted. */
function credentialLabel(credential: NonNullable<RevisionSummary['actor']['credential']>): string {
  const noun = CREDENTIAL_NOUNS[credential.kind]

  if (credential.deleted) {
    return `via a deleted ${noun}`
  }

  return credential.name === null ? `via an unnamed ${noun}` : `via ${noun} ${credential.name}`
}

/**
 * Who made a revision: the account's name now, or the kind of actor when
 * there is no name. When an API key or MCP client acted for the account, it
 * follows: "Sam Example, via key Laptop agent". Without its name it reads "an
 * unnamed key" or "an unnamed MCP client". An unknown kind shows as it is.
 */
export function actorLabel(actor: RevisionSummary['actor']): string {
  const who = actor.name ?? ACTOR_KIND_LABELS.get(actor.kind) ?? actor.kind

  if (actor.credential !== null) {
    return `${who}, ${credentialLabel(actor.credential)}`
  }

  return actor.name === null ? who : `${actor.name}${CREDENTIAL_SUFFIXES.get(actor.kind) ?? ''}`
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

/** What happened to a link, in words: made or removed. An unknown action shows as it is. */
export function linkChangeActionLabel(action: string): string {
  return action === 'created' ? 'Linked' : action === 'deleted' ? 'Unlinked' : action
}

/** A link change's far end that no longer exists. */
export const DELETED_FAR_END_LABEL = 'a deleted record'

/** Why a link change shows no who, where from, why or from what: they belong to a record the person cannot see. */
export const HIDDEN_LINK_PROVENANCE_LABEL = 'Made from a record you cannot see, so who made it and why are hidden.'

/** The link changes list with nothing in it. */
export const NO_LINK_CHANGES_LABEL = 'No link changes.'

const REMOVED_DATE_FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

/** On a revision whose content a platform admin removed. Names the date only, never the admin (VEL-578, ADR-0021). */
export function contentRemovedLabel(redactedAt: string): string {
  return `Content removed on ${REMOVED_DATE_FORMAT.format(new Date(redactedAt))} by a platform admin.`
}

/** Above a comparison with a removed revision in it: its blank or placeholder values are not edits. */
export const REMOVED_CONTENT_COMPARE_NOTE = 'One of these revisions has its content removed. Blank or “Removed” values there are placeholders, not edits.'
