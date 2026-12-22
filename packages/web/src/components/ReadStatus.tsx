import { refusalMessage } from '../api/refusalMessages.ts'
import type { ReadState } from '../api/useApiRead.ts'

type ReadStatusProps<Value> = {
  readonly state: ReadState<Value>
  readonly what: string
  /** The message for a refusal code. Core's own by default. */
  readonly describeRefusal?: (code: string) => string
}

/** What to show while a read loads, fails or is refused. Nothing once it has loaded. */
export function ReadStatus<Value>({ state, what, describeRefusal = refusalMessage }: ReadStatusProps<Value>) {
  switch (state.kind) {
    case 'loading':
      return <p className="text-ink-muted">Loading {what}…</p>
    case 'failed':
      return <p className="text-danger">Could not load {what}: {state.message}</p>
    case 'refused':
      return <p className="text-danger">Could not load {what}: {describeRefusal(state.error)}</p>
    case 'loaded':
      return null
  }
}
