/**
 * The orders a page of records can come in (ADR-0010). Three are built in
 * and work for every type. A type adds more by naming date fields it may be
 * sorted on (`sortableDateFields`), each as `field:<key>`. Both kinds break
 * ties on the id.
 *
 * - `updated`: most recently updated first.
 * - `title`: by title, A to Z, in the database's collation.
 * - `review_by`: soonest review date first, records with none last.
 * - `field:<key>`: soonest date in that field first, records with none last.
 */
export const RECORD_SORTS = ['updated', 'title', 'review_by'] as const

export type BuiltInRecordSort = (typeof RECORD_SORTS)[number]

export const FIELD_SORT_PREFIX = 'field:'

export type FieldRecordSort = `field:${string}`

export type RecordSort = BuiltInRecordSort | FieldRecordSort

/** A top-level field's name, as a type's schema declares it. Rules out `__proto__` and the like. */
export const FIELD_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,99}$/u

export function isBuiltInRecordSort(value: string): value is BuiltInRecordSort {
  return RECORD_SORTS.some((sort) => sort === value)
}

/** The sort by a date field. Throws for a key no type could declare: a bug in the caller. */
export function fieldSort(key: string): FieldRecordSort {
  if (!FIELD_KEY_PATTERN.test(key)) {
    throw new Error(`fieldSort: "${key}" is not a field name`)
  }

  return `${FIELD_SORT_PREFIX}${key}`
}

/** The field a `field:<key>` sort names, or null for a built-in sort or anything malformed. Pure. */
export function fieldSortKey(value: string): string | null {
  if (!value.startsWith(FIELD_SORT_PREFIX)) {
    return null
  }

  const key = value.slice(FIELD_SORT_PREFIX.length)

  return FIELD_KEY_PATTERN.test(key) ? key : null
}

/** True for a well-formed `field:<key>` sort. */
export function isFieldRecordSort(value: string): value is FieldRecordSort {
  return fieldSortKey(value) !== null
}

/** True for a built-in sort or a well-formed field sort. Whether the type allows the field is checked apart. Pure. */
export function isRecordSort(value: string): value is RecordSort {
  return isBuiltInRecordSort(value) || fieldSortKey(value) !== null
}
