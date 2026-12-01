import { z } from 'zod'

import type { RecordIssue } from '../../records/recordRules.ts'
import type { RecordTypeRegistry } from '../../records/recordTypes.ts'
import type { LinkEndView, LinkView, RecordLinks } from '../../services/links.ts'
import type { OwnerCandidateView, RecordTagView } from '../../services/records.ts'

/**
 * What the MCP record tools share: the `type` argument built from the
 * registry, the words for a service's refusal, and the compact shapes of
 * owners, tags and links. Keys are short and in snake_case. Pure.
 */

/**
 * The `type` argument: one of the registry's type names, checked by the
 * schema the client sees. An empty registry, which only tests build, gives an
 * argument nothing passes.
 */
export function recordTypeArgument(registry: RecordTypeRegistry) {
  return z.enum(registry.types.map((type) => type.name))
}

/** The type names, for a description: "project, person, vendor". */
export function typeNames(registry: RecordTypeRegistry): string {
  return registry.types.map((type) => type.name).join(', ')
}

/** Words for the refusals an agent can act on. Any other refusal is sent as its code. */
const REFUSAL_WORDS: Readonly<Record<string, string>> = {
  not_found: 'No record with that id is available to this credential in this workspace. records_list finds records.',
  invalid_status: 'That status is not one of the type’s. type_describe lists them.',
  invalid_cursor: 'Pass back a next_cursor from the same list, with the same type and sort.',
  invalid_title: 'The title filter needs 1 to 200 characters besides spaces.',
}

/**
 * The tool error for a service's refusal: the code, a sentence when there is
 * one, then each issue. `argumentNames` maps the service's input names to the
 * tool's own, such as `ownerId` to `owner_id`, so the agent can find the
 * argument at fault.
 */
export function refusalText(refusal: string, issues: readonly RecordIssue[], argumentNames: Readonly<Record<string, string>> = {}): string {
  const words = REFUSAL_WORDS[refusal]
  const head = words === undefined ? refusal : `${refusal}: ${words}`

  if (issues.length === 0) {
    return head
  }

  const listed = issues.map((issue) => {
    const [first = '', ...rest] = issue.path.split('.')
    const path = [argumentNames[first] ?? first, ...rest].filter((part) => part !== '').join('.')

    return path === '' ? issue.message : `${path}: ${issue.message}`
  })

  return `${head} ${listed.join('; ')}`
}

/** A record's owner, by id, with their name when it is known. */
export interface OwnerAnswer {
  readonly id: string
  readonly name: string | null
}

/** Current Persons' names by id, from the owner candidates every member may see (decision 22). */
export function ownerNamesById(candidates: readonly OwnerCandidateView[]): ReadonlyMap<string, string> {
  return new Map(candidates.map((candidate) => [candidate.id, candidate.title]))
}

export function ownerAnswer(ownerId: string | null, names: ReadonlyMap<string, string>): OwnerAnswer | null {
  return ownerId === null ? null : { id: ownerId, name: names.get(ownerId) ?? null }
}

/** Tags by name. An archived tag still names what the record is about, so it stays. */
export function tagNames(tags: readonly RecordTagView[]): readonly string[] {
  return tags.map((tag) => tag.name)
}

/**
 * The record at a link's far end. A restricted end keeps only what the link
 * service gives: its workspace and, for a current Person, the name. Never a
 * title.
 */
export type LinkEndAnswer =
  | {
      readonly id: string
      readonly workspace_id: string
      readonly type: string
      readonly title: string
      readonly status: string
      readonly archived: boolean
      readonly note?: string
    }
  | {
      readonly restricted: true
      readonly workspace_id: string
      readonly workspace_name: string
      readonly person_name: string | null
      readonly note?: string
    }

/** Links of one kind, label and direction. `derived` marks an owner link, which comes from the record's owner. */
export interface LinkGroupAnswer {
  readonly label: string
  readonly kind: string
  readonly direction: 'out' | 'in'
  readonly derived: boolean
  readonly records: readonly LinkEndAnswer[]
}

function farEndAnswer(far: LinkEndView, note: string | null): LinkEndAnswer {
  const noted = note === null ? {} : { note }

  if (far.restricted) {
    return { restricted: true, workspace_id: far.workspace.id, workspace_name: far.workspace.name, person_name: far.personName, ...noted }
  }

  return { id: far.id, workspace_id: far.workspace.id, type: far.type, title: far.title, status: far.status, archived: far.archived, ...noted }
}

/** The record's links, grouped by direction, kind and label, in the order the link service gives them. */
export function linkGroups(links: RecordLinks): readonly LinkGroupAnswer[] {
  const groups = new Map<string, { readonly head: Omit<LinkGroupAnswer, 'records'>; readonly records: LinkEndAnswer[] }>()

  const add = (link: LinkView): void => {
    const direction = link.direction === 'outgoing' ? 'out' : 'in'
    const key = `${direction} ${link.kind} ${link.label}`
    const group = groups.get(key) ?? { head: { label: link.label, kind: link.kind, direction, derived: link.derived }, records: [] }

    group.records.push(farEndAnswer(link.far, link.note))
    groups.set(key, group)
  }

  links.outgoing.forEach(add)
  links.incoming.forEach(add)

  return [...groups.values()].map(({ head, records }) => ({ ...head, records }))
}

/**
 * The owner's name as the record's owner link shows it: the title of a
 * Person the caller can see, or a current Person's name at a restricted end.
 */
export function ownerNameFromLinks(links: RecordLinks): string | null {
  const owner = links.outgoing.find((link) => link.derived)

  if (owner === undefined) {
    return null
  }

  return owner.far.restricted ? owner.far.personName : owner.far.title
}
