import { describe, expect, it } from 'vitest'

import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { checkFields, envelopeRefusal } from './recordRules.ts'
import { MULTILINE_KEYWORD } from './fieldWidgets.ts'
import { PROJECT_DOCUMENTATION_LINKS_MAX, PROJECT_SUMMARY_MAX_CHARACTERS, PROJECT_TYPE } from './projectType.ts'
import { describeRecordType } from './recordTypes.ts'

describe('the Project type', () => {
  it('needs an owner, has no classification, and has the plan’s statuses', () => {
    expect(PROJECT_TYPE.statuses).toEqual(['idea', 'active', 'paused', 'retired'])
    expect(envelopeRefusal(PROJECT_TYPE, { status: 'active', classification: null, ownerId: null })).toBe('owner_required')
    expect(envelopeRefusal(PROJECT_TYPE, { status: 'active', classification: 'internal', ownerId: 'p' })).toBe('classification_not_allowed')
    expect(envelopeRefusal(PROJECT_TYPE, { status: 'done', classification: null, ownerId: 'p' })).toBe('invalid_status')
    expect(envelopeRefusal(PROJECT_TYPE, { status: 'paused', classification: null, ownerId: 'p' })).toBeNull()
  })

  it('accepts no fields at all, or a summary and documentation links', () => {
    expect(checkFields(PROJECT_TYPE, {})).toEqual({ kind: 'valid', fields: {} })

    const full = {
      summary: '  Lumen holds what the organisation knows about itself.  ',
      documentationLinks: [
        { label: 'Repository docs', url: 'https://example.com/lumen/tree/main/docs' },
        { label: 'Linear project', url: 'http://example.com/project/lumen' },
      ],
    }

    expect(checkFields(PROJECT_TYPE, full)).toEqual({
      kind: 'valid',
      fields: { ...full, summary: 'Lumen holds what the organisation knows about itself.' },
    })
  })

  it('refuses a link that is not a web address, a missing label, an unknown field and a summary that is too long', () => {
    const issuesOf = (fields: unknown) => {
      const checked = checkFields(PROJECT_TYPE, fields)

      return checked.kind === 'invalid' ? checked.issues.map((issue) => issue.path) : checked.kind
    }

    expect(issuesOf({ documentationLinks: [{ label: 'Bad', url: 'javascript:alert(1)' }] })).toEqual(['fields.documentationLinks.0.url'])
    expect(issuesOf({ documentationLinks: [{ label: 'Files', url: 'ftp://example.com/x' }] })).toEqual(['fields.documentationLinks.0.url'])
    expect(issuesOf({ documentationLinks: [{ label: ' ', url: 'https://example.com' }] })).toEqual(['fields.documentationLinks.0.label'])
    expect(issuesOf({ owner: 'someone' })).toEqual(['fields'])
    expect(issuesOf({ summary: 'a'.repeat(PROJECT_SUMMARY_MAX_CHARACTERS + 1) })).toEqual(['fields.summary'])

    const tooMany = Array.from({ length: PROJECT_DOCUMENTATION_LINKS_MAX + 1 }, (_, index) => ({ label: `L${index}`, url: 'https://example.com' }))
    expect(issuesOf({ documentationLinks: tooMany })).toEqual(['fields.documentationLinks'])
  })

  it('refuses a documentation link with sign-in details in its address', () => {
    for (const address of ['https://user:pass@example.com', 'https://ghp_x@github.com/example/app', 'https://x-access-token:ghp_abc@github.com/org/repo']) {
      expect(checkFields(PROJECT_TYPE, { documentationLinks: [{ label: 'Repo', url: address }] }), address).toMatchObject({
        kind: 'invalid',
        issues: [{ path: 'fields.documentationLinks.0.url', message: 'Leave sign-in details out of the address' }],
      })
    }
  })

  it('refuses a summary of only spaces, rather than storing it empty', () => {
    expect(checkFields(PROJECT_TYPE, { summary: '   ' })).toMatchObject({ kind: 'invalid', issues: [{ path: 'fields.summary' }] })
    expect(checkFields(PROJECT_TYPE, { summary: 'One paragraph.' })).toEqual({ kind: 'valid', fields: { summary: 'One paragraph.' } })
  })

  it('is in the production registry, and describes its fields for a generic form', () => {
    const described = describeRecordType(FIXTURE_RECORD_TYPES, 'project')

    expect(described?.ownerRequired).toBe(true)
    expect(described?.fieldsSchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: {
        summary: { type: 'string', maxLength: PROJECT_SUMMARY_MAX_CHARACTERS, title: 'Summary', [MULTILINE_KEYWORD]: true },
        documentationLinks: {
          type: 'array',
          title: 'Documentation links',
          items: {
            type: 'object',
            properties: { label: { type: 'string', title: 'Label' }, url: { type: 'string', format: 'uri', title: 'Address' } },
            required: ['label', 'url'],
          },
        },
      },
    })
    expect(described?.fieldsSchema).not.toHaveProperty('required')
  })
})
