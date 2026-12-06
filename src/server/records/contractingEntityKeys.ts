import { z } from 'zod'

import { CONTRACTING_ENTITY_KEY_MAX_CHARACTERS, CONTRACTING_ENTITY_KEY_PATTERN } from '../db/schema/contractingEntities.ts'
import { CONTRACTING_ENTITY_PICKER } from './fieldWidgets.ts'
import type { ContractingEntityField, RecordFields } from './recordTypes.ts'

/**
 * A record field that names contracting entities (ADR-0025): a list of their
 * keys, at least one and none twice, or a single key (VEL-608). The schema
 * checks only the shape. The record service checks each key names an entry in
 * the managed list, which lives in the database, not in code.
 */

/** More than any real company has. It stops a runaway write. */
const CONTRACTING_ENTITIES_PER_FIELD_MAX = 50

/** One contracting entity's key, such as a reader names in a query. Checks the shape only. */
export const contractingEntityKeySchema = z
  .string()
  .max(CONTRACTING_ENTITY_KEY_MAX_CHARACTERS)
  .regex(new RegExp(CONTRACTING_ENTITY_KEY_PATTERN, 'u'), { message: 'Choose a contracting entity from the list' })

const keySchema = contractingEntityKeySchema.meta(CONTRACTING_ENTITY_PICKER)

/** A required list of contracting entity keys, with the field's title and help text. */
export function contractingEntityKeysSchema(meta: { readonly title: string; readonly description: string }) {
  return z
    .array(keySchema)
    .min(1, { message: 'Choose at least one contracting entity' })
    .max(CONTRACTING_ENTITIES_PER_FIELD_MAX)
    .refine((keys) => new Set(keys).size === keys.length, { message: 'Choose each contracting entity once' })
    .meta(meta)
}

/** A required single contracting entity key, with the field's title and help text (VEL-608). */
export function contractingEntityKeyField(meta: { readonly title: string; readonly description: string }) {
  return contractingEntityKeySchema.meta({ ...CONTRACTING_ENTITY_PICKER, ...meta })
}

/** A contracting entity key a record names, with its path under `fields`, such as `fields.contractingEntities.1`. */
export interface ContractingEntityKeyAt {
  readonly path: string
  readonly value: string
}

/**
 * The keys a contracting entity field holds, with the path of each: each item
 * of a list field, or the one key of a single field (VEL-608). A value of the
 * other shape holds no key, such as one text value a list field held before
 * ADR-0025. Anything that is not text is left out. Pure.
 */
function keysHeld(fields: RecordFields | null, field: ContractingEntityField): readonly ContractingEntityKeyAt[] {
  const value = fields?.[field.key]

  if (!field.list) {
    return typeof value === 'string' ? [{ path: `fields.${field.key}`, value }] : []
  }

  return Array.isArray(value) ? value.flatMap((item, index) => (typeof item === 'string' ? [{ path: `fields.${field.key}.${index}`, value: item }] : [])) : []
}

/**
 * The keys `fields` names in each contracting entity field that the field did
 * not already hold in `before` (null for a new record). The record service
 * checks these against the managed list; a key already held may name an
 * archived entry. A key carried over from a value of the other shape counts as
 * new, so it is checked too. Pure.
 */
export function addedContractingEntityKeys(
  entityFields: readonly ContractingEntityField[],
  fields: RecordFields,
  before: RecordFields | null,
): readonly ContractingEntityKeyAt[] {
  return entityFields.flatMap((field) => {
    const held = new Set(keysHeld(before, field).map((entry) => entry.value))

    return keysHeld(fields, field).filter((entry) => !held.has(entry.value))
  })
}
