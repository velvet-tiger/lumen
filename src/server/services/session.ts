/**
 * What the signed-in person sees about themselves: their account and their
 * workspaces. It knows nothing about HTTP or cookies; `routes/session.ts`
 * finds the account and adapts the answer.
 *
 * The shape matches `sessionSchema` in `src/web/session/session.ts`.
 */

export interface SessionAccount {
  readonly name: string
  readonly email: string
}

export interface SessionWorkspace {
  readonly id: string
  readonly slug: string
  readonly name: string
}

export interface SessionView {
  readonly account: SessionAccount
  readonly workspaces: readonly SessionWorkspace[]
}

/** The signed-in account, from whichever surface found it. */
export interface SignedInAccount {
  readonly id: string
  readonly name: string
  readonly email: string
}

/**
 * Describes the session of a signed-in account.
 *
 * A Google profile can have an empty name. The UI needs something to show, and
 * the address identifies the person, so it stands in for the name.
 */
export function describeSession(account: SignedInAccount): SessionView {
  const name = account.name.trim()

  return {
    account: { name: name.length === 0 ? account.email : name, email: account.email },
    // TODO(LIT-15): list the workspaces the account is a member of. Until
    // workspaces exist, nobody belongs to one, and the UI says so.
    workspaces: [],
  }
}
