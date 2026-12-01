import type { Caller } from '../actor.ts'

/**
 * Where a record or link write goes before it is applied (plan §9.1).
 *
 * Every write goes straight through for now. The record and link services
 * call this before they write, so the decision has one home.
 *
 * TODO(VEL-569): proposals. An agent's write to a type that needs a person's
 * approval (D5, VEL-565) will answer `proposal` here, and the service will
 * hold the change for review instead of applying it.
 *
 * TODO(VEL-548): content guardrails. The check for secrets and patient
 * identifiers in a write's text runs next to this, before the write, for
 * every surface.
 */

export type WriteRoute = 'direct'

/** How a write by `caller` to a record of `type` is applied. Always `direct` until VEL-569. Pure. */
export function writeRoute(_caller: Caller, _type: string): WriteRoute {
  // Both inputs are what the proposal rule will read: the surface and actor, and the record type.
  return 'direct'
}
