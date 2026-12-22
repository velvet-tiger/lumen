import type { ComponentType } from 'react'

/**
 * What an instance's own screens and panels are given, and how it passes them
 * in (ADR-0034). All of it is public API. Each value is a narrow copy, so a
 * change to core's own types does not reach an instance.
 */

/** The workspace a screen or panel is shown in. `role` decides what to offer. The server checks every request. */
export type ComponentWorkspace = {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly role: 'owner' | 'editor' | 'viewer'
}

export type ScreenProps = {
  readonly workspace: ComponentWorkspace
  /** The address after the section, one decoded segment each. Empty at the section's own address. */
  readonly path: readonly string[]
  readonly search: URLSearchParams
  /** The section's own address in this workspace, such as `/w/head-office/rota`. Links start with it. */
  readonly basePath: string
}

/** The record a panel is shown on, as it was last read. The same object until its revision changes, so an effect may depend on it. */
export type PanelRecord = {
  readonly id: string
  readonly type: string
  readonly title: string
  readonly status: string
  readonly archived: boolean
  readonly revision: number
  /** The type's own fields, by key. A field with no value is absent. */
  readonly fields: Readonly<Record<string, unknown>>
}

export type PanelProps = {
  readonly workspace: ComponentWorkspace
  readonly record: PanelRecord
  /** Reads the record again, after a change that may have altered it. */
  readonly reloadRecord: () => void
}

/** The instance's screens and panels, by the key its rail or a layout names. */
export type InstanceComponents = {
  readonly screens: Readonly<Record<string, ComponentType<ScreenProps>>>
  readonly panels: Readonly<Record<string, ComponentType<PanelProps>>>
}
