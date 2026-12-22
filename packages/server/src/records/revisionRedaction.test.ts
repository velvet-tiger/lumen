import { describe, expect, it } from 'vitest'

import { revisionRedactionRefusal, revisionRedactionReasonSchema } from './revisionRedaction.ts'

describe('revisionRedactionRefusal', () => {
  it('allows an earlier revision that has not been removed', () => {
    expect(revisionRedactionRefusal({ revision: 1, currentRevision: 3, redactedAt: null })).toBeNull()
  })

  it('refuses the current revision, whether or not it was removed', () => {
    expect(revisionRedactionRefusal({ revision: 3, currentRevision: 3, redactedAt: null })).toBe('current_revision')
  })

  it('refuses a revision whose content was removed before', () => {
    expect(revisionRedactionRefusal({ revision: 1, currentRevision: 3, redactedAt: new Date('2026-12-05T10:00:00Z') })).toBe('already_redacted')
  })
})

describe('revisionRedactionReasonSchema', () => {
  it('accepts the three reasons, and nothing else', () => {
    for (const reason of ['secret', 'patient_information', 'other']) {
      expect(revisionRedactionReasonSchema.safeParse(reason).success).toBe(true)
    }

    expect(revisionRedactionReasonSchema.safeParse('Jane Citizen').success).toBe(false)
    expect(revisionRedactionReasonSchema.safeParse('').success).toBe(false)
  })
})
