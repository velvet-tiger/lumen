import { z } from 'zod'

import type { Classification } from './classification.ts'
import type { RecordFields, RecordTypeDefinition } from './recordTypes.ts'

/**
 * The rules a record's type sets on its envelope and its fields. Pure: the
 * service checks the owner's type in the database itself.
 */

/** Why an envelope breaks its type's rules. */
export type EnvelopeRefusal =
  /** The status is not one the type allows. */
  | 'invalid_status'
  /** The type has a classification, and none was given. */
  | 'classification_required'
  /** The type has no classification, and one was given. */
  | 'classification_not_allowed'
  /** The type needs an owner, and none was given. */
  | 'owner_required'

/** The envelope values a type has rules about. */
export interface RuledEnvelope {
  readonly status: string
  readonly classification: Classification | null
  readonly ownerId: string | null
}

/** Why `envelope` breaks the rules of `definition`, or null when it keeps them. */
export function envelopeRefusal(definition: RecordTypeDefinition, envelope: RuledEnvelope): EnvelopeRefusal | null {
  if (!definition.statuses.includes(envelope.status)) {
    return 'invalid_status'
  }

  if (definition.hasClassification && envelope.classification === null) {
    return 'classification_required'
  }

  if (!definition.hasClassification && envelope.classification !== null) {
    return 'classification_not_allowed'
  }

  if (definition.ownerRequired && envelope.ownerId === null) {
    return 'owner_required'
  }

  return null
}

/** One problem with an input, for the caller to fix. `path` is dotted, such as `fields.renewal`. */
export interface RecordIssue {
  readonly path: string
  readonly message: string
}

/** Turns Zod's issues into Lumen's, under `prefix`. */
export function toRecordIssues(error: z.ZodError, prefix: string | null): readonly RecordIssue[] {
  return error.issues.map((issue) => ({
    path: [...(prefix === null ? [] : [prefix]), ...issue.path.map(String)].join('.'),
    message: issue.message,
  }))
}

export type FieldsCheck =
  | { readonly kind: 'valid'; readonly fields: RecordFields }
  | { readonly kind: 'invalid'; readonly issues: readonly RecordIssue[] }

/** Checks `fields` against the type's schema, giving the schema's output, which is what gets stored. */
export function checkFields(definition: RecordTypeDefinition, fields: unknown): FieldsCheck {
  const parsed = definition.fields.safeParse(fields)

  return parsed.success ? { kind: 'valid', fields: parsed.data } : { kind: 'invalid', issues: toRecordIssues(parsed.error, 'fields') }
}
