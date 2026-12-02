import { z } from 'zod'

import { WORKSPACE_SLUG_PATTERN } from '../../server/db/schema/workspaces.ts'
import { normaliseName, visibleNameSchema } from '../../server/records/textRules.ts'

/*
 * Schema helpers that `settings.ts` and `sections.ts` share. Each file keeps its
 * own limits and messages.
 */

/** Words for a missing or wrongly typed value. Any other issue, such as an unknown key, keeps Zod's own message. */
export const notSet = (issue: { readonly code?: string; readonly input: unknown }): string | undefined => {
  if (issue.code !== 'invalid_type') {
    return undefined
  }

  return issue.input === undefined ? 'is not set' : 'has the wrong type'
}

/** Trimmed, non-empty text of at most `max` characters, for field help rather than names. */
export const text = (max: number) => z.string({ error: notSet }).trim().min(1, 'is empty').max(max, `is longer than ${max} characters`)

/**
 * A visible name with Lumen's wording for a missing, wrongly typed or too long
 * value. The length is measured after `normaliseName`, the value that
 * `visibleNameSchema` measures. So the names accepted do not change, only the
 * messages.
 */
export const visibleName = (max: number) =>
  z
    .string({ error: notSet })
    .transform(normaliseName)
    .pipe(z.string().max(max, `is longer than ${max} characters`))
    .pipe(visibleNameSchema(max))

/** A workspace-style slug: lower-case letters, digits and single hyphens, at most `max` characters. */
export const slugSchema = (max: number) =>
  z
    .string({ error: notSet })
    .regex(new RegExp(WORKSPACE_SLUG_PATTERN, 'u'), 'must be lower-case letters, digits and single hyphens')
    .max(max, `is longer than ${max} characters`)

/** The first value that appears more than once, or undefined when every value is unique. */
export const firstRepeated = (values: readonly string[]): string | undefined => values.find((value, index) => values.indexOf(value) !== index)
