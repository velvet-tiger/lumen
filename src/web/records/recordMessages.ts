import { refusalMessage } from '../api/refusalMessages.ts'

/**
 * What to tell a person when a record route refuses: each key is an `error`
 * code from `src/server/routes/records.ts`. A code with no entry here falls
 * back to the shared messages, such as `unauthenticated`.
 *
 * `forbidden` and `slug_taken` mean something different for records than
 * for workspaces, so they have their own wording here.
 */
const RECORD_MESSAGE_TABLE: Readonly<Record<string, string>> = {
  not_found: 'Lumen could not find that record. It may have been removed, or you may no longer have access.',
  forbidden: 'Only an editor or owner of this workspace can change records.',
  invalid_input: 'Lumen could not use part of that. Check the form and try again.',
  invalid_request: 'Lumen could not read that request. Check the form and try again.',
  unknown_type: 'Lumen does not know that kind of record.',
  invalid_title: 'Enter a title of 1 to 200 characters.',
  invalid_slug: 'A short name may use lower-case letters, digits and single hyphens only.',
  slug_required: 'Lumen could not make a short name from that title. Use some letters or digits from A to Z.',
  slug_taken: 'Another record of this kind in this workspace already has a title that gives the same short name. Change the title.',
  invalid_status: 'Choose one of the statuses offered.',
  classification_required: 'Choose a classification.',
  classification_not_allowed: 'This kind of record has no classification.',
  classification_fixed: 'This kind of record always has the classification shown. Keep it.',
  owner_required: 'Choose an owner.',
  invalid_classification: 'Choose one of the classifications offered.',
  invalid_owner: 'The owner must be a current person in the Company people directory. Choose another.',
  owner_in_use: 'This person still owns other records.',
  person_outside_company: 'People live in the Company workspace. Add this person there.',
  email_taken: 'Another person already has this work email.',
  manager_invalid: 'The manager must be a current person in the Company people directory.',
  manager_cycle: 'That manager would make a loop: a person cannot manage themselves or anyone above them.',
  manager_in_use: 'Another person still names this person as their manager.',
  person_field_in_use: 'Another record still names this person, for example as a vendor’s reviewer.',
  too_large: 'That is too long to save. Shorten the body or the fields.',
  invalid_fields: 'Some fields need fixing. Each one says what is wrong.',
  invalid_review_by: 'Enter the review date as a date.',
  tag_invalid: 'One of the tags is not in this workspace’s list, or is archived. An archived tag can stay on a record that has it, but cannot be added.',
  archived: 'This record is archived. Restore it before changing it.',
  already_archived: 'This record is already archived.',
  not_archived: 'This record is not archived.',
  invalid_cursor: 'Lumen could not load more records. Reload the list.',
  body_required: 'Write the page’s text. A page cannot be empty.',
  invalid_parent: 'The parent must be a current page in this workspace. Choose another, or none.',
  page_has_children: 'Other pages sit under this page. Move them first.',
  provenance_required: 'Say what this change does, and cite at least one source.',
  no_change: 'The record is at that revision now, so there is nothing to revert.',
  cancelled: 'Lumen stopped that change before saving it, so nothing was saved. Try again.',
  idempotency_key_reused: 'That request key was already used for a different change. Try again.',
  stale: 'Someone else saved this record first. Nothing of yours was saved.',
  if_match_required: 'Lumen did not say which version you changed. Reload and try again.',
  invalid_if_match: 'Lumen did not say which version you changed. Reload and try again.',
  revision_redacted: 'That revision’s content was removed, so it cannot be restored. Choose another revision.',
}

// A Map, so a code such as `constructor` cannot reach Object's prototype.
const RECORD_MESSAGES: ReadonlyMap<string, string> = new Map(Object.entries(RECORD_MESSAGE_TABLE))

/** Every record code with its own message. */
export const KNOWN_RECORD_REFUSAL_CODES: readonly string[] = [...RECORD_MESSAGES.keys()]

/** A readable message for a refusal from a record route. */
export function recordRefusalMessage(code: string): string {
  return RECORD_MESSAGES.get(code) ?? refusalMessage(code)
}

/**
 * What to tell a person when a link route refuses: each key is an `error`
 * code from `src/server/routes/links.ts`. A code with no entry here falls
 * back to the record messages, then the shared ones.
 */
const LINK_MESSAGE_TABLE: Readonly<Record<string, string>> = {
  not_found: 'Lumen could not find that record or link. It may have been removed, or you may no longer have access.',
  forbidden: 'Only an editor or owner of this workspace can change its links.',
  invalid_input: 'Lumen could not use that link. Choose a kind and a record, and keep the note to 500 characters.',
  unknown_link_kind: 'This kind of record cannot link to that record with that kind of link.',
  link_exists: 'These records are already linked that way.',
  link_limit_reached: 'This record can have only one link of this kind. Remove the one it has first.',
  self_link: 'A record cannot link to itself.',
  archived: 'One of the two records is archived. Restore it before changing its links.',
  too_large: 'That note is too long. Keep it to 500 characters.',
}

const LINK_MESSAGES: ReadonlyMap<string, string> = new Map(Object.entries(LINK_MESSAGE_TABLE))

/** Every link code with its own message. */
export const KNOWN_LINK_REFUSAL_CODES: readonly string[] = [...LINK_MESSAGES.keys()]

/** A readable message for a refusal from a link route. */
export function linkRefusalMessage(code: string): string {
  return LINK_MESSAGES.get(code) ?? recordRefusalMessage(code)
}

/**
 * What to tell a person when an external reference route refuses: each key
 * is an `error` code from `src/server/routes/externalRefs.ts`. A code with
 * no entry here falls back to the record messages, then the shared ones.
 * `external_unavailable` comes with the provider's own message, which the
 * panel shows after this one.
 */
const EXTERNAL_REF_MESSAGE_TABLE: Readonly<Record<string, string>> = {
  not_found: 'Lumen could not find that record or reference. It may have been removed, or you may no longer have access.',
  forbidden: 'Only an editor or owner of this workspace can change its external references.',
  invalid_input: 'Lumen could not use that. Choose the kind of item, and paste its id or address.',
  invalid_address: 'Lumen could not read that. Paste the item’s id, or its address from the outside system.',
  object_type_not_allowed: 'This kind of record cannot point at that kind of item.',
  not_connected: 'This workspace is not connected to that system. An owner can connect it in Settings.',
  external_not_found: 'The outside system has no item with that id.',
  external_unavailable: 'The outside system did not answer, so nothing changed. Try again later.',
  duplicate: 'This record already points at that item.',
  too_many: 'This record has as many external references as it can hold. Remove one first.',
  archived: 'This record is archived. Restore it before changing its external references.',
  stale_revision: 'Someone else saved this record first. Nothing of yours was saved.',
  too_large: 'That is too long. Paste only the item’s id or address.',
  search_not_supported: 'Lumen cannot search that system. Paste the item’s id or address instead.',
  too_many_of_kind: 'This record already holds as many references of this kind as it can. Remove one first.',
  contacts_not_supported: 'This kind of item has no contacts to list.',
}

const EXTERNAL_REF_MESSAGES: ReadonlyMap<string, string> = new Map(Object.entries(EXTERNAL_REF_MESSAGE_TABLE))

/** Every external reference code with its own message. */
export const KNOWN_EXTERNAL_REF_REFUSAL_CODES: readonly string[] = [...EXTERNAL_REF_MESSAGES.keys()]

/** A readable message for a refusal from an external reference route. */
export function externalRefRefusalMessage(code: string): string {
  return EXTERNAL_REF_MESSAGES.get(code) ?? recordRefusalMessage(code)
}

/** What to say when contacts cannot be shown: the outside system's own words when it gave some (VEL-559). Pure. */
export function contactsFailureMessage(error: string, detail: string | null): string {
  return `Contacts can’t be shown right now. ${detail ?? externalRefRefusalMessage(error)}`
}

/**
 * What to tell a person when loading more of a record's link changes is
 * refused. Only `invalid_input` differs from a link route's wording: here it
 * means the page cursor, not a link the person chose.
 */
const LINK_CHANGES_MESSAGES: ReadonlyMap<string, string> = new Map([['invalid_input', 'Lumen could not load more link changes. Reload the page and try again.']])

/** A readable message for a refusal from the link changes route. */
export function linkChangesRefusalMessage(code: string): string {
  return LINK_CHANGES_MESSAGES.get(code) ?? linkRefusalMessage(code)
}

/**
 * What to tell a person when an attachment route refuses: each key is an
 * `error` code from `src/server/routes/attachments.ts`. Every code has its
 * own wording, because a file's `not_found` or `too_large` is not a record's.
 */
const ATTACHMENT_MESSAGE_TABLE: Readonly<Record<string, string>> = {
  not_found: 'Lumen could not find that file or its record. It may have been removed, or you may no longer have access.',
  forbidden: 'Only an editor or owner of this workspace can add or remove files.',
  invalid_input: 'Lumen cannot store that file. It must not be empty, and its name must be 1 to 255 visible characters.',
  invalid_request: 'Lumen could not read that upload. Choose the file again.',
  too_large: 'That file is larger than Lumen accepts.',
  archived: 'This record is archived. Restore it before adding or removing files.',
  attachments_not_accepted: 'This kind of record takes no files.',
  uploads_busy: 'Lumen is busy with other uploads. Wait a few seconds and try again.',
  too_many_uploads: 'Two of your uploads are still running. Wait for one to finish, then try again.',
  upload_timeout: 'The file took too long to arrive. Check your connection and try again.',
}

const ATTACHMENT_MESSAGES: ReadonlyMap<string, string> = new Map(Object.entries(ATTACHMENT_MESSAGE_TABLE))

/** Every attachment code with its own message. */
export const KNOWN_ATTACHMENT_REFUSAL_CODES: readonly string[] = [...ATTACHMENT_MESSAGES.keys()]

/** A readable message for a refusal from an attachment route. `too_large` names the limit when it is known. */
export function attachmentRefusalMessage(code: string, limit: string | null): string {
  if (code === 'too_large' && limit !== null) {
    return `That file is larger than Lumen accepts. Attach a file of at most ${limit}.`
  }

  return ATTACHMENT_MESSAGES.get(code) ?? refusalMessage(code)
}

/**
 * What to tell a person when a tag route refuses: each key is an `error`
 * code from `src/server/routes/tags.ts`. Every code has its own wording,
 * because a tag's `not_found` or `forbidden` is not a record's.
 */
const TAG_MESSAGE_TABLE: Readonly<Record<string, string>> = {
  not_found: 'Lumen could not find that tag. It may have been deleted, or you may no longer have access.',
  forbidden: 'Only an editor or owner of this workspace can change its tags.',
  invalid_input: 'Enter a tag name of 1 to 80 visible characters, with no control, zero-width or text-direction characters.',
  invalid_request: 'Lumen could not read that request. Check the name and try again.',
  too_large: 'That name is too long. Keep it to 80 characters.',
  tag_name_taken: 'This workspace already has a tag with that name. Names count as the same whatever their capitals.',
  tag_limit_reached: 'This workspace has 500 tags, counting archived ones, which is the most it can have. Delete an unused tag first.',
  tag_in_use: 'Records still carry this tag, so it cannot be deleted. Archive it instead: it leaves the pickers and stays on those records.',
  already_archived: 'This tag is already archived.',
  not_archived: 'This tag is not archived.',
}

const TAG_MESSAGES: ReadonlyMap<string, string> = new Map(Object.entries(TAG_MESSAGE_TABLE))

/** Every tag code with its own message. */
export const KNOWN_TAG_REFUSAL_CODES: readonly string[] = [...TAG_MESSAGES.keys()]

/** A readable message for a refusal from a tag route. */
export function tagRefusalMessage(code: string): string {
  return TAG_MESSAGES.get(code) ?? refusalMessage(code)
}

/**
 * What to tell a person when a handbook route refuses: each key is an
 * `error` code from `src/server/routes/handbook.ts`. A code with no entry
 * here falls back to the record messages, then the shared ones.
 */
const HANDBOOK_MESSAGE_TABLE: Readonly<Record<string, string>> = {
  not_found: 'Lumen could not find that page. It may have been removed, or you may no longer have access.',
  forbidden: 'Only an editor or owner of this workspace can move pages.',
  invalid_input: 'Lumen could not move the page there. Reload the handbook and try again.',
  invalid_parent: 'A page can only go under a current page in this workspace.',
  page_cycle: 'A page cannot go under itself or under one of its own pages.',
  archived: 'The page, or the page you chose to put it under, is archived. Restore it first.',
  stale: 'Someone else changed the handbook first. It has been reloaded. Nothing of yours was moved.',
  too_large: 'Lumen could not read that move. Reload the handbook and try again.',
}

const HANDBOOK_MESSAGES: ReadonlyMap<string, string> = new Map(Object.entries(HANDBOOK_MESSAGE_TABLE))

/** Every handbook code with its own message. */
export const KNOWN_HANDBOOK_REFUSAL_CODES: readonly string[] = [...HANDBOOK_MESSAGES.keys()]

/** A readable message for a refusal from a handbook route. */
export function handbookRefusalMessage(code: string): string {
  return HANDBOOK_MESSAGES.get(code) ?? recordRefusalMessage(code)
}

/**
 * What to tell a person when a revert from the History panel is refused.
 * A revert sends no form, so the record messages that point at the form
 * have their own wording here. Any other code falls back to the record
 * messages.
 */
const REVERT_MESSAGE_TABLE: Readonly<Record<string, string>> = {
  invalid_input: 'That revision no longer fits this kind of record, so it cannot be restored. Edit the record instead.',
  slug_taken: 'Another record of this kind now has that revision’s short name, so it cannot be restored. Edit the record instead.',
  not_found: 'Lumen could not find that revision, or the record. It may have been removed, or you may no longer have access.',
  no_change: 'The record is at that revision now, so there is nothing to revert.',
}

const REVERT_MESSAGES: ReadonlyMap<string, string> = new Map(Object.entries(REVERT_MESSAGE_TABLE))

/** Where a revert's issue is about the revision as a whole. The message for the code already says it. */
const WHOLE_REVISION_PATH = 'toRevision'

/**
 * A readable message for a refused revert, saying each thing once: the
 * message for the code, then what the server found wrong with particular
 * values, such as a field the type no longer allows. An issue about the
 * revision as a whole repeats the message, so it is left out. A field's
 * issue is named by the field, as the edit form's notice names it.
 */
export function revertRefusalMessage(code: string, issues: readonly { readonly path: string; readonly message: string }[]): string {
  const details = issues
    .filter((issue) => issue.path !== WHOLE_REVISION_PATH)
    .map((issue) => (issue.path.startsWith('fields.') ? `${issue.path.slice('fields.'.length)}: ${issue.message}.` : `${issue.message}.`))

  return [REVERT_MESSAGES.get(code) ?? recordRefusalMessage(code), ...details].join(' ')
}
