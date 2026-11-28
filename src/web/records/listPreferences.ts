import { z } from 'zod'

import { RECORD_SORTS } from './recordApi.ts'

/**
 * A person's default filters and sort for one type's list, kept in this
 * browser's local storage. A convenience only: nothing else reads it, and a
 * browser that blocks storage simply has no defaults.
 */

const preferencesSchema = z.object({
  status: z.string().max(100).nullable(),
  ownerId: z.string().max(200).nullable(),
  fields: z.record(z.string().max(100), z.string().max(500)),
  sort: z.enum(RECORD_SORTS),
  includeArchived: z.boolean(),
})

export type ListPreferences = Readonly<z.infer<typeof preferencesSchema>>

export const DEFAULT_LIST_PREFERENCES: ListPreferences = { status: null, ownerId: null, fields: {}, sort: 'updated', includeArchived: false }

function storageKey(type: string): string {
  return `lumen:record-list:${type}`
}

/** The storage, or null when the browser refuses it, as a private window may. */
function storage(): Storage | null {
  try {
    return window.localStorage
  } catch (error: unknown) {
    // Reading `localStorage` throws a SecurityError when storage is blocked.
    if (error instanceof DOMException) {
      return null
    }

    throw error
  }
}

/** The saved defaults for `type`, or Lumen's own when none are saved or they no longer parse. */
export function loadListPreferences(type: string): ListPreferences {
  const raw = storage()?.getItem(storageKey(type)) ?? null

  if (raw === null) {
    return DEFAULT_LIST_PREFERENCES
  }

  try {
    const parsed = preferencesSchema.safeParse(JSON.parse(raw))

    return parsed.success ? parsed.data : DEFAULT_LIST_PREFERENCES
  } catch (error: unknown) {
    // Only text that is not JSON is expected: something else wrote the key.
    if (!(error instanceof SyntaxError)) {
      throw error
    }

    return DEFAULT_LIST_PREFERENCES
  }
}

/** Saves `preferences` as the defaults for `type`. False when the browser would not store them. */
export function saveListPreferences(type: string, preferences: ListPreferences): boolean {
  const target = storage()

  if (target === null) {
    return false
  }

  try {
    target.setItem(storageKey(type), JSON.stringify(preferences))
    return true
  } catch (error: unknown) {
    // A full or blocked storage throws a DOMException, such as QuotaExceededError.
    if (error instanceof DOMException) {
      return false
    }

    throw error
  }
}

/** Removes the saved defaults for `type`, so Lumen's own apply. */
export function clearListPreferences(type: string): void {
  try {
    storage()?.removeItem(storageKey(type))
  } catch (error: unknown) {
    // Blocked storage has nothing saved to remove.
    if (!(error instanceof DOMException)) {
      throw error
    }
  }
}
