import { refusalMessage as coreRefusalMessage } from '../api/refusalMessages.ts'

/** An extension's own messages, by refusal code. */
export type RefusalMessages = Readonly<Record<string, string>>

/** The codes any extension may answer without declaring them. Core's own words for some of these are about one core screen. */
const EXTENSION_MESSAGES: ReadonlyMap<string, string> = new Map([
  ['forbidden', 'Your role in this workspace does not allow that.'],
  ['invalid_input', 'Something entered was not accepted. Check it and try again.'],
  ['conflict', 'That changed while you were working. Reload and try again.'],
])

/** What to tell a person about a refusal: the extension's own message, or Lumen's. An unknown code is shown as it is. */
export function refusalMessage(code: string, own: RefusalMessages = {}): string {
  return (Object.hasOwn(own, code) ? own[code] : undefined) ?? EXTENSION_MESSAGES.get(code) ?? coreRefusalMessage(code)
}
