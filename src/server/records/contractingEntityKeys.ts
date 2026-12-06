import { z } from 'zod'

import { CONTRACTING_ENTITY_KEY_MAX_CHARACTERS, CONTRACTING_ENTITY_KEY_PATTERN } from '../db/schema/contractingEntities.ts'
import { CONTRACTING_ENTITY_PICKER } from './fieldWidgets.ts'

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
