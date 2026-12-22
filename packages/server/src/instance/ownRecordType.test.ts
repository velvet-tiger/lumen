import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import {
  checkServerInstance,
  contractingEntityKeyField,
  contractingEntityKeysSchema,
  fieldSort,
  KELPIE_PROVIDER_NAME,
  multilineText,
  MULTILINE,
  PERSON_PICKER,
  storableDateSchema,
  visibleText,
  webAddressSchema,
} from '../index.ts'
import type { RecordExternalRefDefinition, RecordIssue, RecordLayout, RecordLinkDefinition, RecordTypeDefinition, RecordUnderCheck } from '../index.ts'
import { checkFields, recordCheckIssues } from '../records/recordRules.ts'
import { fixtureInstance } from '../testing/fixtureInstance/instance.ts'

/*
 * An instance's own record type, written with the public entry and Zod alone,
 * as docs/customisation/server.md tells an adopter to. The other imports only
 * check it.
 */

const heldAt: RecordLinkDefinition = { kind: 'held_at', targetType: 'vendor', label: 'Held at', inverseLabel: 'Holds' }
const company: RecordExternalRefDefinition = { provider: KELPIE_PROVIDER_NAME, objectType: 'company', label: 'Kelpie company', limit: 1 }

const layout: RecordLayout = {
  sections: [
    { heading: 'Event', columns: [['field:venue', 'field:page', 'field:notes', 'body'], ['status', 'owner', 'tags', 'reviewBy', 'updated']], widths: [2, 1] },
    { columns: [['field:heldOn', 'field:host', 'field:payer', 'field:entities', 'links', 'externalRefs', 'attachments', 'history']] },
  ],
}

function checkEvent({ status, fields }: RecordUnderCheck, today: string): readonly RecordIssue[] {
  return status === 'held' && typeof fields.heldOn === 'string' && fields.heldOn > today ? [{ path: 'fields.heldOn', message: 'A held event is not in the future' }] : []
}

const EVENT_TYPE: RecordTypeDefinition = {
  name: 'event',
  description: 'An event we run.',
  fields: z
    .object({
      venue: visibleText(z.string().trim().min(1).max(200)).meta({ title: 'Venue' }),
      page: webAddressSchema(2_000).optional().meta({ title: 'Web page' }),
      notes: multilineText(z.string().max(4_000)).optional().meta({ title: 'Notes', ...MULTILINE }),
      heldOn: storableDateSchema.meta({ title: 'Date' }),
      host: z.string().min(1).max(100).optional().meta({ title: 'Host', ...PERSON_PICKER }),
      payer: contractingEntityKeyField({ title: 'Paid by', description: 'The entity that pays.' }),
      entities: contractingEntityKeysSchema({ title: 'Run by', description: 'The entities that run it.' }),
    })
    .strict(),
  statuses: ['planned', 'held'],
  reviewIntervalMonths: 12,
  hasClassification: false,
  ownerRequired: true,
  links: [heldAt],
  externalRefs: [company],
  sortableDateFields: ['heldOn'],
  defaultSort: fieldSort('heldOn'),
  listColumns: ['heldOn', 'venue'],
  checkRecord: checkEvent,
  layout,
}

const FIELDS = { venue: 'Town hall', page: 'https://example.com', notes: 'Doors at six.\nBring a badge.', heldOn: '2026-05-01', host: 'person-1', payer: 'north', entities: ['north', 'south'] }

describe('a record type an instance defines with the public entry alone', () => {
  it('is registered beside core’s types', () => {
    expect(checkServerInstance({ ...fixtureInstance, recordTypes: [...fixtureInstance.recordTypes, EVENT_TYPE] }).recordTypes.find('event')).toBe(EVENT_TYPE)
  })

  it('accepts good fields and refuses what each public field schema refuses', () => {
    expect(checkFields(EVENT_TYPE, FIELDS)).toEqual({ kind: 'valid', fields: FIELDS })

    const bad = { venue: 'Town\u200bhall', page: 'ftp://example.com', notes: 'Six\u200b', heldOn: '0000-01-01', payer: 'North Pty', entities: ['north', 'north'] }
    const check = checkFields(EVENT_TYPE, bad)

    expect(check.kind === 'invalid' ? [...new Set(check.issues.map((issue) => issue.path))].toSorted() : check).toEqual(Object.keys(bad).map((key) => `fields.${key}`).toSorted())
  })

  it('runs its own rule on the status and the fields together', () => {
    expect(recordCheckIssues(EVENT_TYPE, { status: 'held', fields: FIELDS }, '2026-04-30')).toEqual([{ path: 'fields.heldOn', message: 'A held event is not in the future' }])
    expect(recordCheckIssues(EVENT_TYPE, { status: 'held', fields: FIELDS }, '2026-05-01')).toEqual([])
  })
})
