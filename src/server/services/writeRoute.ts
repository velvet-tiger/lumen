import type { Caller } from '../actor.ts'

/**
 * Where a record or link write goes before it is applied (plan §9.1).
 *
 * Every write goes straight through for now. The record and link services
 * call this before they write, so the decision has one home.
 *
 * TODO(LIT-63): proposals. An agent's write to a type that needs a person's
 * approval (D5, LIT-59) will answer `proposal` here, and the service will
 * hold the change for review instead of applying it.
 *
 * TODO(LIT-42): content guardrails. The check for secrets and patient
 * identifiers in a write's text runs next to this, before the write, for
 * every surface.
 */

export type WriteRoute = 'direct'

/** How a write by `caller` to a record of `type` is applied. Always `direct` until LIT-63. Pure. */
export function writeRoute(_caller: Caller, _type: string): WriteRoute {
  // Both inputs are what the proposal rule will read: the surface and actor, and the record type.
  return 'direct'
}
