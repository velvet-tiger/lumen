import { recordLayoutSchema } from '../recordApi.ts'
import type { RecordLayout } from '../recordApi.ts'
import { reconcileLayout } from './layoutDraft.ts'

/**
 * The Arrange editor's drafts in this browser's `localStorage`, one per type
 * (VEL-649), so a reload or another record of the same type keeps the draft.
 * Development only; deleted with the editor.
 */

const KEY_PREFIX = 'lumen.layoutDraft.'

function keyOf(typeName: string): string {
  return `${KEY_PREFIX}${typeName}`
}

/** A stored draft, or null when there is none or it does not parse. */
function parseDraft(stored: string | null): RecordLayout | null {
  if (stored === null) {
    return null
  }

  try {
    const parsed = recordLayoutSchema.safeParse(JSON.parse(stored))

    return parsed.success ? parsed.data : null
  } catch (error: unknown) {
    // A draft that is not JSON was written by something else: treat it as no draft.
    if (error instanceof SyntaxError) {
      return null
    }

    throw error
  }
}

/** The type's draft, made whole for its current items, or null when it has none. */
export function readDraft(typeName: string, items: readonly string[]): RecordLayout | null {
  const draft = parseDraft(window.localStorage.getItem(keyOf(typeName)))

  return draft === null ? null : reconcileLayout(draft, items)
}

export function writeDraft(typeName: string, layout: RecordLayout): void {
  window.localStorage.setItem(keyOf(typeName), JSON.stringify(layout))
}

export function clearDraft(typeName: string): void {
  window.localStorage.removeItem(keyOf(typeName))
}

/** Every type's stored draft, by type name. */
export function readAllDrafts(): ReadonlyMap<string, RecordLayout> {
  const drafts = new Map<string, RecordLayout>()

  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index)
    const draft = key?.startsWith(KEY_PREFIX) === true ? parseDraft(window.localStorage.getItem(key)) : null

    if (key !== null && draft !== null) {
      drafts.set(key.slice(KEY_PREFIX.length), draft)
    }
  }

  return drafts
}
