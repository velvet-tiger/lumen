import { refusalMessage } from '../api/refusalMessages.ts'
import type { ReadState } from '../api/useApiRead.ts'

/** What to show while a read loads, fails or is refused. Nothing once it has loaded. */
export function ReadStatus<Value>({ state, what }: { readonly state: ReadState<Value>; readonly what: string }) {
  switch (state.kind) {
    case 'loading':
      return <p className="text-ink-muted">Loading {what}…</p>
    case 'failed':
      return <p className="text-danger">Could not load {what}: {state.message}</p>
    case 'refused':
      return <p className="text-danger">Could not load {what}: {refusalMessage(state.error)}</p>
    case 'loaded':
      return null
  }
}
