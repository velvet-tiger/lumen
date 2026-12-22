/**
 * Item ids of a record layout (VEL-649), as the server's type registry names
 * them: the envelope items, the body, the record page's panels, and each
 * top-level field as `field:<key>`. A panel of the instance's own is
 * `panel:<key>` (ADR-0034).
 */

const FIELD_ITEM_PREFIX = 'field:'
const PANEL_ITEM_PREFIX = 'panel:'

/** Envelope items the record page shows as a term and a value, like a field. */
const FIELD_LIKE_ITEMS: ReadonlySet<string> = new Set(['status', 'owner', 'tags', 'reviewBy', 'classification', 'updated'])

/** The item id of a top-level typed field. */
export function fieldItemId(key: string): string {
  return `${FIELD_ITEM_PREFIX}${key}`
}

/** The field key an item id names, or null for an item that is not a field. */
export function fieldKeyOf(id: string): string | null {
  return id.startsWith(FIELD_ITEM_PREFIX) ? id.slice(FIELD_ITEM_PREFIX.length) : null
}

/** The key of the instance's own panel an item id names, or null for any other item. */
export function panelKeyOf(id: string): string | null {
  return id.startsWith(PANEL_ITEM_PREFIX) ? id.slice(PANEL_ITEM_PREFIX.length) : null
}

/** True for an item the record page shows as a term and a value: the envelope's values and each field. */
export function isFieldLikeItem(id: string): boolean {
  return FIELD_LIKE_ITEMS.has(id) || fieldKeyOf(id) !== null
}
