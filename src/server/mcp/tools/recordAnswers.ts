import { z } from 'zod'

import { serverInstance } from '../../../instance/server/settings.ts'
import { REVISION_SOURCE_MAX_CHARACTERS, REVISION_SOURCES_MAX } from '../../records/provenance.ts'
import type { RecordIssue } from '../../records/recordRules.ts'
import type { RecordTypeRegistry } from '../../records/recordTypes.ts'
import type { AttachmentRefusal } from '../../services/attachments.ts'
import type { ExternalRefRefusal } from '../../services/externalRefs.ts'
import type { LinkEndView, LinkRefusal, LinkView, RecordLinks } from '../../services/links.ts'
import { RECORD_TITLE_MAX_CHARACTERS } from '../../services/records.ts'
import type { RecordRefusal, RecordTagView } from '../../services/records.ts'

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

/** A refusal from the record, link, attachment or external reference service. */
export type ServiceRefusal = RecordRefusal | LinkRefusal | AttachmentRefusal | ExternalRefRefusal

/** Words for the refusals an agent can act on. Any other refusal is sent as its code. */
const REFUSAL_WORDS: Readonly<Partial<Record<ServiceRefusal, string>>> = {
  not_found: 'No record with that id is available to this credential in this workspace. records_list finds records.',
  forbidden: 'This credential may only read in this workspace. Writing needs an editor key, used by a person who is an editor or owner there.',
  provenance_required: 'Every write over MCP needs change_summary, saying what the change does, and sources, at least one real URL, file path or ticket id it is based on.',
  cancelled: 'The request was cancelled or ran out of time before the change was saved, so nothing was saved. Check with record_get before trying again.',
  idempotency_key_reused: 'This idempotency_key was used in the last 24 hours for a different create. Use a new key for each new record.',
  archived: 'An archived record cannot be changed. It gains or loses no links or references. A person can restore it in Lumen.',
  already_archived: 'The record is already archived.',
  unknown_type: 'That is not a record type. types_list lists them.',
  unknown_link_kind: 'The source record’s type declares no link of that kind to the target’s type. type_describe lists each type’s links.',
  link_exists: 'These two records are already linked with that kind.',
  link_limit_reached: 'The source record’s type allows one link of that kind to that type, and the record already has one. record_get lists its links; link_delete removes one first.',
  self_link: 'A record cannot link to itself.',
  invalid_owner: `The owner must be the id of a current Person in ${serverInstance.personDirectory.name}. records_list with type person finds them, in a workspace where they can be read.`,
  owner_required: `This type needs an owner_id: the id of a current Person in ${serverInstance.personDirectory.name}.`,
  slug_taken: 'Another record of this type in this workspace has that slug. Pass another slug, or change the title.',
  invalid_status: 'That status is not one of the type’s. type_describe lists them.',
  invalid_cursor: 'Pass back a next_cursor from the same list, with the same type and sort.',
  invalid_title: `The title filter needs 1 to ${RECORD_TITLE_MAX_CHARACTERS} characters besides spaces.`,
  tag_invalid: 'This workspace has no tag with that name. Tag names match ignoring case.',
  duplicate: 'The record already points at this item. record_get lists its external_refs.',
  too_many: 'The record already holds as many references as one record may. Remove one first.',
  too_many_of_kind: 'The record already holds as many references of this kind as its type allows. Remove one first.',
  invalid_address: 'That is not an id or an address the provider reads. Pass the item’s id, or its web address in the other system.',
  object_type_not_allowed: 'This kind of record takes no references from that provider or of that object type. record_get lists the kinds in external_ref_kinds.',
  not_connected: 'This workspace has no working connection to that provider. A workspace owner can connect it in the workspace’s settings.',
  external_not_found: 'The provider says no such item exists. Check the id or address.',
  external_unavailable: 'The provider could not answer, so nothing was saved.',
}

/**
 * An issue's path under the tool's argument names. The first segment is
 * renamed. A wrapper the tool does not have, which maps to '', is dropped,
 * and the segment after it is renamed in its place: an update's
 * `changes.reviewBy` is the tool's `review_by`. Pure.
 */
function toolPath(path: string, argumentNames: Readonly<Record<string, string>>): string {
  const [first = '', ...rest] = path.split('.')
  const renamed = argumentNames[first] ?? first

  if (renamed === '' && first !== '' && rest.length > 0) {
    return toolPath(rest.join('.'), argumentNames)
  }

  return [renamed, ...rest].filter((part) => part !== '').join('.')
}

/**
 * The tool error for a service's refusal: the code, a sentence when there is
 * one, then each issue. `argumentNames` maps the service's input names to the
 * tool's own, such as `ownerId` to `owner_id`, so the agent can find the
 * argument at fault.
 */
export function refusalText(refusal: ServiceRefusal, issues: readonly RecordIssue[], argumentNames: Readonly<Record<string, string>> = {}): string {
  const words = REFUSAL_WORDS[refusal]
  const head = words === undefined ? refusal : `${refusal}: ${words}`

  if (issues.length === 0) {
    return head
  }

  const listed = issues.map((issue) => {
    const path = toolPath(issue.path, argumentNames)

    return path === '' ? issue.message : `${path}: ${issue.message}`
  })

  return `${head} ${listed.join('; ')}`
}

/**
 * The service input names a write tool's issues can name, as the write tools
 * call them. `changes` is an update's wrapper: its issues name the changed
 * argument itself.
 */
export const WRITE_ARGUMENT_NAMES: Readonly<Record<string, string>> = {
  summary: 'change_summary',
  ownerId: 'owner_id',
  tagIds: 'tag_ids',
  reviewBy: 'review_by',
  parentId: 'parent_id',
  expectedRevision: 'expected_revision',
  targetId: 'target_id',
  idempotencyKey: 'idempotency_key',
  changes: '',
}

/** A required argument's message when it is left out, so the SDK's refusal says what it is for. */
function requiredMessage(what: string) {
  return (issue: { readonly input: unknown }) => (issue.input === undefined ? `Required: ${what}` : undefined)
}

/**
 * The provenance every write tool takes (decision 63). Both are required, so
 * an agent's change always says what it did and what it was based on. The
 * service checks their content: a summary or a source of spaces only, or an
 * empty list, is refused as `provenance_required`, naming the argument, as a
 * left-out one would be by the SDK.
 */
export const provenanceArguments = {
  change_summary: z
    .string({ error: requiredMessage('say what this change does, in one line') })
    .describe('Required. What this change does and why, in one line of up to 500 characters. People read it in the record’s history.'),
  sources: z
    // Bounded here as the service bounds them, so the SDK refuses an oversized list before the tool runs.
    .array(
      z
        .string()
        .trim()
        .max(REVISION_SOURCE_MAX_CHARACTERS, { message: `Keep each source to ${REVISION_SOURCE_MAX_CHARACTERS} characters` }),
      { error: requiredMessage('cite at least one URL, file path or ticket id this change is based on') },
    )
    .max(REVISION_SOURCES_MAX, { message: `Cite at most ${REVISION_SOURCES_MAX} sources` })
    .describe(
      'Required. At least one, at most 20: the URLs, file paths or ticket ids this change is based on, each up to 2,000 characters. Cite only sources you read. Never invent a source or a fact.',
    ),
}

/** A record's or link's id, as a tool takes it: the write tools and `record_link_history`. */
export const recordIdArgument = z.string().min(1).max(200)

/** A record's owner, by id, with their name when it is known. */
export interface OwnerAnswer {
  readonly id: string
  readonly name: string | null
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
 * title. `link_id` is there for a stored link whose source the caller can
 * read: link_delete takes it, from an editor of that source.
 */
export type LinkEndAnswer =
  | {
      readonly link_id?: string
      readonly id: string
      readonly workspace_id: string
      readonly type: string
      readonly title: string
      readonly status: string
      readonly archived: boolean
      readonly note?: string
    }
  | {
      readonly link_id?: string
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

export function farEndAnswer(far: LinkEndView, linkId: string | null, note: string | null): LinkEndAnswer {
  const noted = note === null ? {} : { note }
  // The link service gives an id only for a link the caller can act on: never for an owner link, or one from a record out of reach.
  const identified = linkId === null ? {} : { link_id: linkId }

  if (far.restricted) {
    return { ...identified, restricted: true, workspace_id: far.workspace.id, workspace_name: far.workspace.name, person_name: far.personName, ...noted }
  }

  return { ...identified, id: far.id, workspace_id: far.workspace.id, type: far.type, title: far.title, status: far.status, archived: far.archived, ...noted }
}

/** The record's links, grouped by direction, kind and label, in the order the link service gives them. */
export function linkGroups(links: RecordLinks): readonly LinkGroupAnswer[] {
  const groups = new Map<string, { readonly head: Omit<LinkGroupAnswer, 'records'>; readonly records: LinkEndAnswer[] }>()

  const add = (link: LinkView): void => {
    const direction = link.direction === 'outgoing' ? 'out' : 'in'
    const key = `${direction} ${link.kind} ${link.label}`
    const group = groups.get(key) ?? { head: { label: link.label, kind: link.kind, direction, derived: link.derived }, records: [] }

    group.records.push(farEndAnswer(link.far, link.id, link.note))
    groups.set(key, group)
  }

  links.outgoing.forEach(add)
  links.incoming.forEach(add)

  return [...groups.values()].map(({ head, records }) => ({ ...head, records }))
}
