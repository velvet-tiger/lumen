/**
 * What to tell a person when the API refuses a change. Each key is an
 * `error` code a Lumen route answers with: the refusals in
 * `packages/server/src/routes/workspaces.ts`, `packages/server/src/routes/admin.ts`,
 * `packages/server/src/routes/contractingEntities.ts`, `packages/server/src/routes/activity.ts` and the shared request checks.
 *
 * An unknown code still gets a message, with the code, so nothing is hidden.
 */

const MESSAGE_TABLE: Readonly<Record<string, string>> = {
  unauthenticated: 'Your session has ended. Reload the page and sign in again.',
  not_found: 'Lumen could not find that. It may have been removed, or you may no longer have access.',
  forbidden: 'Only an owner of this workspace can do that.',
  forbidden_origin: 'Lumen refused the change because it did not come from a Lumen page. Reload and try again.',
  invalid_request: 'Lumen could not read that request. Check the form and try again.',
  invalid_role: 'Choose owner, editor or viewer.',
  invalid_email: 'That is not an email address.',
  domain_not_allowed: 'That address is not in an allowed company domain, so it could never sign in.',
  already_member: 'That person is already a member of this workspace.',
  already_invited: 'That address already has a pending invitation with another role. Cancel it first.',
  last_owner: 'A workspace with members must keep an owner. Make someone else an owner first.',
  limit_reached: 'This workspace has reached its limit of members or pending invitations.',
  revoked: 'That address had its access revoked. A platform admin must reinstate it first.',
  email_unverified: 'Google has not verified this address, so Lumen cannot accept it.',
  invalid_slug: 'A short name may use lower-case letters, digits and single hyphens only.',
  invalid_name: 'Enter a name of 1 to 100 characters.',
  slug_taken: 'Another workspace already uses that short name.',
  unknown_account: 'There is no account for that person. They must sign in once first.',
  not_invited: 'That address has no invitation to sign in.',
  cannot_revoke_self: 'You cannot revoke your own access.',
  last_platform_admin: 'That is the last platform admin who can sign in. Make someone else a platform admin first.',
  current_revision: 'The record is still at that revision, so its content cannot be removed. Save a change to the record first, then remove this revision.',
  already_redacted: 'The content of that revision was already removed.',
  // The contracting entity list (ADR-0025), changed on /admin.
  invalid_contracting_entity_key: 'A key may use lower-case letters, digits and single underscores only, up to 100 characters.',
  invalid_contracting_entity_name: 'Enter a name of 1 to 100 characters.',
  contracting_entity_key_taken: 'Another contracting entity already uses that key. Keys never change, even when an entry is archived.',
  contracting_entity_name_taken: 'Another contracting entity already has that name.',
  contracting_entity_already_archived: 'That contracting entity is already archived.',
  contracting_entity_not_archived: 'That contracting entity is not archived.',
  // The Kelpie Cloud connection routes (VEL-556, `packages/server/src/routes/kelpieConnections.ts`).
  invalid_input: 'Enter the Kelpie Cloud address and the workspace key.',
  invalid_address: 'Check the address. Lumen sends the key only to Kelpie Cloud over https, or to a local address on this computer.',
  invalid_key: 'Check the key. A Kelpie workspace key starts with kp_.',
  not_connected: 'No Kelpie key is saved yet. Connect the workspace first.',
  // The activity feed's dates (VEL-551).
  invalid_window: 'Check the dates. From must be before To, and the two can be at most a year apart. With no To, the feed ends now.',
  // Any guarded route can answer this (VEL-549), for a read as well as a change.
  rate_limited: 'Too many requests. Wait a minute and try again.',
}

// A Map, so a code such as `constructor` cannot reach Object's prototype.
const MESSAGES: ReadonlyMap<string, string> = new Map(Object.entries(MESSAGE_TABLE))

/** Every code with its own message. */
export const KNOWN_REFUSAL_CODES: readonly string[] = [...MESSAGES.keys()]

/** A readable message for a refusal code. */
export function refusalMessage(code: string): string {
  return MESSAGES.get(code) ?? `Lumen refused that change. (Code: ${code}.)`
}
