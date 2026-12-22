import { describe, expect, it } from 'vitest'

import { instance } from './instance.ts'
import { instanceSections } from './sections.ts'
import { instanceSettings } from './settings.ts'

describe("Literad's rail", () => {
  it('lists the entries in rail order, with the data and compliance sections in groups, and lands on the handbook', () => {
    expect(instanceSections.sections.map((entry) => entry.slug)).toEqual(['handbook', 'data', 'compliance', 'activity', 'search', 'settings'])
    expect(instanceSections.landingSection).toBe('handbook')
  })

  it('holds Projects, Systems, People, Vendors and Contracts in the data group, in that order', () => {
    const group = instanceSections.sections.find((entry) => entry.slug === 'data')

    expect(group).toMatchObject({ slug: 'data', label: 'Data' })
    expect(group && 'sections' in group ? group.sections.map((section) => section.slug) : []).toEqual(['projects', 'systems', 'people', 'vendors', 'contracts'])
  })

  it('holds Frameworks, Obligations, Controls and Evidence in the compliance group, in that order', () => {
    const group = instanceSections.sections.find((entry) => entry.slug === 'compliance')

    expect(group).toMatchObject({ slug: 'compliance', label: 'Compliance' })
    expect(group && 'sections' in group ? group.sections.map((section) => section.slug) : []).toEqual(['frameworks', 'obligations', 'controls', 'evidence'])
  })
})

describe('the server instance contract', () => {
  it('holds the settings, the record types and the sections, each as its file declares them', () => {
    expect(instance.settings).toBe(instanceSettings)
    expect(instance.recordTypes.map((type) => type.name)).toEqual(['project', 'person', 'vendor', 'contract', 'system', 'page', 'framework', 'obligation', 'control', 'evidence'])
    expect(instance.sections).toBe(instanceSections)
  })
})
