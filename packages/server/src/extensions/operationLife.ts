import type { Caller } from '../actor.ts'
import type { ScopedWorkspace } from '../db/workspaceScope.ts'

/**
 * One run of an extension's operation, from its first line to its answer
 * (VEL-762, ADR-0033).
 *
 * The data helpers and core's services both make their calls through it, so
 * the rules are in one place:
 *
 * - Once the operation has ended, every call throws. An extension that keeps
 *   its context would otherwise serve the next person with this caller's
 *   workspace and role.
 * - Inside `data.write`, only the write's own transaction works. Any other
 *   call takes a second database connection while the write holds one, and
 *   enough requests doing that wait on each other for ever.
 * - Each call is awaited. One still running at the end fails the operation,
 *   because its result would go unreported.
 * - A call that throws fails the operation, even when the extension hides the
 *   error. A refusal is an answer, and does not throw.
 */

type State = 'running' | 'writing' | 'ended'
type Access = 'read' | 'write'

export interface OperationFacts {
  readonly caller: Caller
  readonly workspace: ScopedWorkspace
  readonly access: Access
  /** Aborts when nobody is waiting for the answer any more. */
  readonly signal: AbortSignal
}

export interface OperationLife extends OperationFacts {
  /** Aborts with the request, and when the operation ends. A write checks it just before it commits. */
  readonly signal: AbortSignal
  /** Makes one call outside a write. Refuses a change in an operation declared `read`. */
  readonly call: <Value>(access: Access, work: () => Promise<Value>) => Promise<Value>
  /** Makes one `data.write`, which nothing else may overlap. */
  readonly write: <Value>(work: () => Promise<Value>) => Promise<Value>
  /** Throws the first error a call threw, so a write never commits after one. */
  readonly throwIfFailed: () => void
  readonly hasEnded: () => boolean
}

export interface OperationRun {
  readonly life: OperationLife
  /** Throws when a call failed or is still running. */
  readonly assertSettled: () => void
  readonly end: () => void
}

/**
 * The promise itself, never reported by Node as unhandled. An extension that
 * forgets to await a call would otherwise stop the server when it fails. The
 * failure is not lost: the operation fails with it.
 */
export function handled<Value>(promise: Promise<Value>): Promise<Value> {
  promise.catch(() => undefined)

  return promise
}

interface Moment {
  readonly state: State
  /** How many calls have not settled yet. */
  readonly running: number
}

/** Why an operation may not make this call now, or null when it may. Pure. */
function callProblem({ state, running }: Moment, declared: Access, call: { readonly access: Access; readonly alone: boolean }): string | null {
  if (state === 'ended') {
    return 'An extension used the context of an operation that has ended'
  }

  if (state === 'writing') {
    return "An extension called data or a core service inside data.write. Use the write's tx, or make the call before or after the write"
  }

  if (call.access === 'write' && declared !== 'write') {
    return "An extension tried to write in an operation declared 'read'"
  }

  return call.alone && running > 0 ? 'An extension started a write while another of its calls was running. Await each one' : null
}

export function startOperation(facts: OperationFacts): OperationRun {
  let state: State = 'running'
  let running = 0
  let failure: { readonly error: unknown } | null = null
  const ended = new AbortController()

  const settle = async <Value>(during: State, work: () => Promise<Value>): Promise<Value> => {
    running += 1
    state = during

    try {
      return await work()
    } finally {
      running -= 1
      state = state === 'ended' ? 'ended' : 'running'
    }
  }

  const make = async <Value>(access: Access, during: 'running' | 'writing', work: () => Promise<Value>): Promise<Value> => {
    try {
      const problem = callProblem({ state, running }, facts.access, { access, alone: during === 'writing' })

      if (problem !== null) {
        throw new Error(problem)
      }

      return await settle(during, work)
    } catch (error: unknown) {
      failure ??= { error }
      throw error
    }
  }

  const throwIfFailed = (): void => {
    if (failure !== null) {
      throw failure.error
    }
  }

  return {
    life: {
      ...facts,
      signal: AbortSignal.any([facts.signal, ended.signal]),
      call: (access, work) => handled(make(access, 'running', work)),
      write: (work) => handled(make('write', 'writing', work)),
      throwIfFailed,
      hasEnded: () => state === 'ended',
    },
    assertSettled: () => {
      throwIfFailed()

      if (running > 0) {
        throw new Error('An extension answered before one of its calls had finished. Await each one')
      }
    },
    end: () => {
      state = 'ended'
      ended.abort()
    },
  }
}

/** Runs an operation, and ends its life however it finishes. */
export async function runOperationLife<Value>(facts: OperationFacts, work: (life: OperationLife) => Promise<Value>): Promise<Value> {
  const { life, assertSettled, end } = startOperation(facts)

  try {
    const answer = await work(life)
    assertSettled()

    return answer
  } finally {
    end()
  }
}

/**
 * Who called an operation, as an extension holds it: something to pass to
 * core's services, and nothing to read. Core's own `Caller` may change without
 * breaking an extension, and an extension cannot make one up.
 */
export class ExtensionCaller {
  readonly #life: OperationLife

  constructor(life: OperationLife) {
    this.#life = life
  }

  /** The operation behind a caller. Null for anything core did not make. */
  static lifeOf(caller: unknown): OperationLife | null {
    return typeof caller === 'object' && caller !== null && #life in caller ? caller.#life : null
  }
}
