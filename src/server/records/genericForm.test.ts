import { describe, expect, it } from 'vitest'

// The UI's form builder, imported so a type the generic screens cannot show
// fails here, when the type is added. The file is pure TypeScript.
import { fieldControls } from '../../web/records/fieldControls.ts'
import { describeRecordType } from './recordTypes.ts'
import { RECORD_TYPES } from './registry.ts'

describe('every production type in the generic record screens', () => {
  it('has only fields the generic form can show', () => {
    for (const type of RECORD_TYPES.types) {
      const described = describeRecordType(RECORD_TYPES, type.name)

      expect(described, type.name).not.toBeNull()
      const unsupported = fieldControls(described?.fieldsSchema ?? {}).filter((control) => control.kind === 'unsupported')
      expect(unsupported, type.name).toEqual([])
    }
  })

  it('shows a Project’s summary as several lines and its documentation links as rows', () => {
    const controls = fieldControls(describeRecordType(RECORD_TYPES, 'project')?.fieldsSchema ?? {})

    expect(controls.map((control) => [control.key, control.kind])).toEqual([
      ['summary', 'multiline'],
      ['documentationLinks', 'rows'],
    ])
  })
})
