import { isAbsolute } from 'node:path'

import { z } from 'zod'

import { EXTERNAL_REF_PROVIDER_DECLARATIONS } from '../externalRefs/providers.ts'
import { createRecordTypeRegistry, recordTypeProblems } from '../records/recordTypes.ts'
import type { RecordTypeDefinition, RecordTypeRegistry } from '../records/recordTypes.ts'
import { InvalidInstanceError } from './invalidInstance.ts'
import { notSet } from './schemaRules.ts'
import { parseInstanceSections } from './sections.ts'
import type { InstanceSections } from './sections.ts'
import { parseServerInstanceSettings } from './settings.ts'
import type { ServerInstanceSettings } from './settings.ts'

/**
 * What an instance passes to the server, the worker and the commands
 * (ADR-0032): plain values, not yet checked.
 */
export type ServerInstance = {
  /** What `make seed` creates and converts. */
  readonly settings: ServerInstanceSettings
  /** The record types to register, in the order the types API lists them. Keep Person: owners are always Persons. */
  readonly recordTypes: readonly RecordTypeDefinition[]
  /** The rail. */
  readonly sections: InstanceSections
  /** The absolute path of the instance's own migrations, applied after core's. It needs a `meta/_journal.json`, even with no migrations. */
  readonly migrationsFolder: string
}

/** An instance core has checked. Only `checkServerInstance` makes one. */
export type CheckedServerInstance = {
  readonly settings: ServerInstanceSettings
  readonly recordTypes: RecordTypeRegistry
  readonly sections: InstanceSections
  readonly migrationsFolder: string
}

/**
 * The parts of a type the registry's own checks read without looking first.
 * A type that lacks one would otherwise stop start-up with a stack that names
 * no field.
 */
const recordTypesShape = z.array(
  z.looseObject(
    {
      name: z.string({ error: notSet }),
      description: z.string({ error: notSet }),
      statuses: z.array(z.string({ error: notSet }), { error: notSet }),
      links: z.array(z.looseObject({}, { error: notSet }), { error: notSet }),
    },
    { error: notSet },
  ),
  { error: notSet },
)

function checkRecordTypes(declared: readonly RecordTypeDefinition[]): RecordTypeRegistry {
  const shape = recordTypesShape.safeParse(declared)
  const problems = shape.success
    ? recordTypeProblems(declared, EXTERNAL_REF_PROVIDER_DECLARATIONS)
    : shape.error.issues.map((issue) => [issue.path.join('.'), issue.message].filter((part) => part !== '').join(' '))

  if (problems.length > 0) {
    throw new InvalidInstanceError(`The instance's record types are invalid: ${problems.join('; ')}.`)
  }

  return createRecordTypeRegistry(declared, EXTERNAL_REF_PROVIDER_DECLARATIONS)
}

function checkMigrationsFolder(declared: unknown): string {
  if (typeof declared !== 'string' || !isAbsolute(declared)) {
    throw new InvalidInstanceError("The instance's migrationsFolder is invalid: it must be an absolute path.")
  }

  return declared
}

/** The names the rail may list, read without trusting the types, so a bad type does not hide a bad rail. */
function declaredTypeNames(declared: unknown): readonly string[] {
  const names = z.array(z.looseObject({ name: z.string() }).transform((type) => type.name).catch('')).safeParse(declared)

  return names.success ? names.data : []
}

/**
 * Checks every part of an instance and builds its record type registry.
 * Throws one `InvalidInstanceError` naming every part that is wrong, so a
 * person fixes them in one go. Every entry function in core runs this before
 * anything else, so a consumer cannot skip it.
 */
export function checkServerInstance(declared: ServerInstance): CheckedServerInstance {
  const problems: string[] = []
  const collect = <Part>(check: () => Part): Part | undefined => {
    try {
      return check()
    } catch (error: unknown) {
      if (!(error instanceof InvalidInstanceError)) {
        throw error
      }

      problems.push(error.message)
      return undefined
    }
  }

  const settings = collect(() => parseServerInstanceSettings(declared.settings))
  const recordTypes = collect(() => checkRecordTypes(declared.recordTypes))
  const sections = collect(() => parseInstanceSections(declared.sections, { recordTypeNames: declaredTypeNames(declared.recordTypes) }))
  const migrationsFolder = collect(() => checkMigrationsFolder(declared.migrationsFolder))

  if (settings === undefined || recordTypes === undefined || sections === undefined || migrationsFolder === undefined) {
    throw new InvalidInstanceError(problems.join(' '))
  }

  return { settings, recordTypes, sections, migrationsFolder }
}
