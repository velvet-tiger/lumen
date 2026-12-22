import { z } from 'zod'

import type { Classification } from './classification.ts'
import type { RecordFields, RecordTypeDefinition, RecordUnderCheck } from './recordTypes.ts'
import { addMonths } from './reviewDate.ts'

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
  /** The type fixes its classification, and the record carries another. */
  | 'classification_fixed'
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

  if (definition.fixedClassification !== undefined && envelope.classification !== definition.fixedClassification) {
    return 'classification_fixed'
  }

  if (definition.ownerRequired && envelope.ownerId === null) {
    return 'owner_required'
  }

  return null
}

/** True when the type needs a body and `body` holds nothing but white space. Pure. */
export function bodyMissing(definition: RecordTypeDefinition, body: string): boolean {
  return definition.bodyRequired === true && body.trim() === ''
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
  | { readonly kind: 'too_large'; readonly issue: RecordIssue }

/**
 * Checks the size of `fields`, then checks them against the type's schema,
 * giving the schema's output, which is what gets stored.
 */
export function checkFields(definition: RecordTypeDefinition, fields: unknown): FieldsCheck {
  const sizeIssue = fieldsSizeIssue(fields)

  if (sizeIssue !== null) {
    return { kind: 'too_large', issue: sizeIssue }
  }

  const parsed = definition.fields.safeParse(fields)

  return parsed.success ? { kind: 'valid', fields: parsed.data } : { kind: 'invalid', issues: toRecordIssues(parsed.error, 'fields') }
}

/**
 * The longest body a record may have, in characters. Far above any handbook
 * page, but it stops one write from filling the database or the log of
 * revisions (VEL-527).
 */
export const RECORD_BODY_MAX_CHARACTERS = 1_000_000

/** The most bytes a record's fields may take as JSON (256 KiB). Checked before the type's schema, so a huge value is never parsed. */
export const RECORD_FIELDS_MAX_BYTES = 262_144

/** The issue for fields over RECORD_FIELDS_MAX_BYTES, or null when they fit. `fields` came from JSON, so it serialises. */
export function fieldsSizeIssue(fields: unknown): RecordIssue | null {
  const json = JSON.stringify(fields)

  // Undefined: no fields were sent. The type's schema refuses that.
  if (json === undefined || Buffer.byteLength(json, 'utf8') <= RECORD_FIELDS_MAX_BYTES) {
    return null
  }

  return { path: 'fields', message: `The fields take more than ${RECORD_FIELDS_MAX_BYTES} bytes as JSON` }
}

/**
 * The issues the type's `checkRecord` rule finds in the record as it will be
 * after a change: its status and fields together. None when the type has no
 * such rule. `today` is `YYYY-MM-DD` in UTC. Pure.
 */
export function recordCheckIssues(definition: RecordTypeDefinition, record: RecordUnderCheck, today: string): readonly RecordIssue[] {
  return definition.checkRecord === undefined ? [] : definition.checkRecord(record, today)
}

/**
 * The review interval in months for a record with these fields: the value
 * of the type's `reviewIntervalField` when the record sets it, and the
 * type's `reviewIntervalMonths` otherwise (decision 127). Shared by create
 * and, later, marking a record reviewed (VEL-547). Throws for a value the
 * type's schema would never let through, such as a fraction. Pure.
 */
export function reviewIntervalMonthsOf(definition: RecordTypeDefinition, fields: RecordFields): number {
  const key = definition.reviewIntervalField

  if (key === undefined) {
    return definition.reviewIntervalMonths
  }

  const value = fields[key]

  if (value === undefined || value === null) {
    return definition.reviewIntervalMonths
  }

  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(`Record type "${definition.name}": the review interval field "${key}" holds ${JSON.stringify(value)}, not a whole number of months`)
  }

  return value
}

/** The review date a new record gets when the caller names none: `now` plus its review interval. Pure. */
export function defaultReviewDate(definition: RecordTypeDefinition, fields: RecordFields, now: Date): string {
  return addMonths(now, reviewIntervalMonthsOf(definition, fields))
}
