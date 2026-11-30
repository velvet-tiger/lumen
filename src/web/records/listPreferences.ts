import { z } from 'zod'

import type { ScalarControl } from './fieldControls.ts'
import { isRecordSort } from './recordApi.ts'
import type { RecordSort } from './recordApi.ts'

/**
 * A person's default filters and sort for one type's list, kept in this
 * browser's local storage. A convenience only: nothing else reads it, and a
 * browser that blocks storage simply has no defaults.
 */

const preferencesSchema = z.object({
  status: z.string().max(100).nullable(),
  ownerId: z.string().max(200).nullable(),
  // Defaults saved before tags existed have none.
  tagId: z.string().max(200).nullable().default(null),
  fields: z.record(z.string().max(100), z.string().max(500)),
  // Any sort's form. Whether this type still offers it is checked by supportedPreferences.
  sort: z.string().max(120).refine(isRecordSort),
  includeArchived: z.boolean(),
  // Defaults saved before types could hide statuses have none.
  includeHidden: z.boolean().default(false),
})

export type ListPreferences = Readonly<z.infer<typeof preferencesSchema>>

/** Lumen's own defaults for a type's list: no filters, in the type's default order. */
export function defaultListPreferences(defaultSort: RecordSort): ListPreferences {
  return { status: null, ownerId: null, tagId: null, fields: {}, sort: defaultSort, includeArchived: false, includeHidden: false }
}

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

/** The saved defaults for `type`, or `fallback` when none are saved or they no longer parse. */
export function loadListPreferences(type: string, fallback: ListPreferences): ListPreferences {
  const raw = storage()?.getItem(storageKey(type)) ?? null

  if (raw === null) {
    return fallback
  }

  try {
    const parsed = preferencesSchema.safeParse(JSON.parse(raw))

    return parsed.success ? parsed.data : fallback
  } catch (error: unknown) {
    // Only text that is not JSON is expected: something else wrote the key.
    if (!(error instanceof SyntaxError)) {
      throw error
    }

    return fallback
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

/** What a list can filter on now, to check saved defaults against. */
export interface ListOptions {
  readonly statuses: readonly string[]
  readonly ownerIds: readonly string[]
  /** The workspace's tags, archived ones included. Defaults are per type, so a saved tag may be another workspace's. */
  readonly tagIds: readonly string[]
  readonly filterable: readonly ScalarControl[]
  /** Every sort the type's list offers. */
  readonly sorts: readonly RecordSort[]
  /** The type's default sort, which replaces a saved sort the type no longer offers. */
  readonly defaultSort: RecordSort
  /** True when the type hides some statuses from its list. Otherwise a saved toggle for them means nothing. */
  readonly hidesStatuses: boolean
}

/** True when `value` is one a filter on `control` can hold. */
function fitsFilter(control: ScalarControl, value: string): boolean {
  if (control.kind === 'select') {
    return control.options.includes(value)
  }

  return control.kind === 'boolean' ? value === 'true' || value === 'false' : true
}

/**
 * Saved defaults with anything the type or the person's access no longer
 * supports dropped: a status the type has lost, an owner no longer offered,
 * a tag this workspace does not have (deleted, or another workspace's), a
 * field filter on a field that is gone or a choice it no longer has, or a
 * sort on a field the type no longer sorts on, which becomes the type's
 * default. A saved "show hidden" for a type that now hides nothing is
 * cleared.
 * Without this, one stale default would make the list refuse until Reset.
 * Pure.
 */
export function supportedPreferences(preferences: ListPreferences, options: ListOptions): ListPreferences {
  const fields = Object.fromEntries(
    Object.entries(preferences.fields).filter(([key, value]) => {
      const control = options.filterable.find((candidate) => candidate.key === key)

      return control !== undefined && fitsFilter(control, value)
    }),
  )

  return {
    ...preferences,
    status: preferences.status !== null && options.statuses.includes(preferences.status) ? preferences.status : null,
    ownerId: preferences.ownerId !== null && options.ownerIds.includes(preferences.ownerId) ? preferences.ownerId : null,
    tagId: preferences.tagId !== null && options.tagIds.includes(preferences.tagId) ? preferences.tagId : null,
    fields,
    sort: options.sorts.includes(preferences.sort) ? preferences.sort : options.defaultSort,
    includeHidden: options.hidesStatuses && preferences.includeHidden,
  }
}
