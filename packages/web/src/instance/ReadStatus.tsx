import type { ReadState } from '../api/useApiRead.ts'
import { ReadStatus as CoreReadStatus } from '../components/ReadStatus.tsx'
import { refusalMessage } from './refusals.ts'
import type { RefusalMessages } from './refusals.ts'

/** What to show while a read loads, fails or is refused. Nothing once it has loaded. `messages` are the extension's own, by refusal code. */
export function ReadStatus<Value>({ state, what, messages }: { readonly state: ReadState<Value>; readonly what: string; readonly messages?: RefusalMessages }) {
  return <CoreReadStatus state={state} what={what} describeRefusal={(code) => refusalMessage(code, messages)} />
}
