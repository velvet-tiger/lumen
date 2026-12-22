import { createContext, useContext } from 'react'
import type { ComponentType } from 'react'

import type { Rail } from '../shell/sections.ts'
import type { InstanceComponents, PanelProps, ScreenProps } from './componentTypes.ts'

/** Checks and looks up the components an instance passes to `mountLumen` (ADR-0034). */

/** Thrown when an instance passes something that is not a component, or a key no section or layout could name. */
export class InvalidComponentsError extends Error {
  override readonly name = 'InvalidComponentsError'
}

/** Thrown when the server names a screen or panel the instance has no component for. */
export class MissingComponentsError extends Error {
  override readonly name = 'MissingComponentsError'
}

/** The form the server gives a screen's or a panel's key. */
const COMPONENT_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

/** What `memo`, `forwardRef` and `lazy` make: objects, not functions. An element also has a `$$typeof`, and is not one of these. */
const COMPONENT_OBJECTS: ReadonlySet<unknown> = new Set([Symbol.for('react.memo'), Symbol.for('react.forward_ref'), Symbol.for('react.lazy')])

function isComponent(value: unknown): boolean {
  return typeof value === 'function' || (typeof value === 'object' && value !== null && '$$typeof' in value && COMPONENT_OBJECTS.has(value.$$typeof))
}

function componentProblems(option: 'screens' | 'panels', declared: unknown): readonly string[] {
  if (typeof declared !== 'object' || declared === null || Array.isArray(declared)) {
    return [`${option} must be an object that maps each key to a component`]
  }

  return Object.entries(declared).flatMap(([key, value]) => [
    ...(COMPONENT_KEY.test(key) ? [] : [`${option} has the key "${key}", which must be lower-case letters, digits and single hyphens`]),
    ...(isComponent(value) ? [] : [`${option} "${key}" is not a component`]),
  ])
}

/** Checks what the instance passed, before anything is shown. Throws with every problem named. */
export function parseInstanceComponents({ screens = {}, panels = {} }: Partial<InstanceComponents>): InstanceComponents {
  const problems = [...componentProblems('screens', screens), ...componentProblems('panels', panels)]

  if (problems.length > 0) {
    throw new InvalidComponentsError(`The instance's components are invalid: ${problems.join('; ')}.`)
  }

  return { screens, panels }
}

/** The component under a key, or undefined. Only the instance's own keys count, never one from Object's prototype such as `constructor`. */
export function findScreen({ screens }: InstanceComponents, key: string): ComponentType<ScreenProps> | undefined {
  return Object.hasOwn(screens, key) ? screens[key] : undefined
}

export function findPanel({ panels }: InstanceComponents, key: string): ComponentType<PanelProps> | undefined {
  return Object.hasOwn(panels, key) ? panels[key] : undefined
}

/**
 * Throws when the rail shows a screen, or a layout places a panel, that has no
 * component. Run when the rail loads, so a build that lacks one fails for
 * everyone at sign-in and not for the person who opens that record.
 */
export function requireComponents(rail: Rail, components: InstanceComponents): void {
  const screens = rail.sections.flatMap(({ shows }) => (shows.kind === 'screen' && findScreen(components, shows.screen) === undefined ? [`the screen "${shows.screen}"`] : []))
  const panels = rail.panels.flatMap((key) => (findPanel(components, key) === undefined ? [`the panel "${key}"`] : []))
  const missing = [...screens, ...panels]

  if (missing.length > 0) {
    throw new MissingComponentsError(`This app has no component for ${missing.join(', ')}. Pass each one to mountLumen.`)
  }
}

/** For an app with no screen or panel of its own. */
export const NO_COMPONENTS: InstanceComponents = { screens: {}, panels: {} }

export const InstanceComponentsContext = createContext<InstanceComponents>(NO_COMPONENTS)

export function useInstanceComponents(): InstanceComponents {
  return useContext(InstanceComponentsContext)
}
