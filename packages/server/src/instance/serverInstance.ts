import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'

import { z } from 'zod'

import { InvalidJournalError, journalPath, parseJournal } from '../db/migrations.ts'
import type { Extension } from '../extensions/extension.ts'
import { checkExtensions } from '../extensions/extensionChecks.ts'
import type { CheckedExtension } from '../extensions/extensionChecks.ts'
import type { InstanceProvider } from '../externalRefs/instanceProvider.ts'
import { checkProviders } from '../externalRefs/instanceProviderChecks.ts'
import type { CheckedProviders } from '../externalRefs/instanceProviderChecks.ts'
import type { ExternalRefProviderDeclaration } from '../externalRefs/provider.ts'
import { createRecordTypeRegistry, PERSON_RECORD_TYPE, recordTypeProblems } from '../records/recordTypes.ts'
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
  /** What `lumen seed` creates and converts. */
  readonly settings: ServerInstanceSettings
  /** The record types to register, in the order the types API lists them. Person must be one: owners are always Persons. */
  readonly recordTypes: readonly RecordTypeDefinition[]
  /** The rail. */
  readonly sections: InstanceSections
  /**
   * The absolute path of the instance's own migrations, applied after core's.
   * It holds the `meta/_journal.json` that `lumen db-generate-instance` writes.
   * Leave it out when the instance has no tables of its own.
   */
  readonly migrationsFolder?: string | undefined
  /** The instance's own REST routes and MCP tools, each made with `defineExtension` (ADR-0033). */
  readonly extensions?: readonly Extension[] | undefined
  /**
   * The outside systems a record may point at (ADR-0026): `KELPIE_PROVIDER`,
   * and the instance's own made with `defineExternalRefProvider`. Leave it out
   * for none.
   */
  readonly externalRefProviders?: readonly InstanceProvider[] | undefined
}

/** An instance core has checked. Only `checkServerInstance` makes one. */
export type CheckedServerInstance = {
  readonly settings: ServerInstanceSettings
  readonly recordTypes: RecordTypeRegistry
  readonly sections: InstanceSections
  /** Null when the instance has no migrations. */
  readonly migrationsFolder: string | null
  readonly extensions: readonly CheckedExtension[]
  readonly externalRefProviders: CheckedProviders
}

export type CheckOptions = {
  /** True for the one command that writes a new migrations folder. Everything else refuses a folder with no journal. */
  readonly allowNewMigrationsFolder?: boolean
  /** True for the web service, which calls the instance's own providers. It runs each one's `create`, so a provider that does not match its declaration is refused here. */
  readonly createProviders?: boolean
}

const textValue = z.string({ error: notSet })
const textList = z.array(textValue, { error: notSet })

const layoutShape = z.looseObject(
  {
    sections: z.array(
      z.looseObject(
        {
          heading: textValue.optional(),
          columns: z.array(textList, { error: notSet }),
          widths: z.array(z.number({ error: notSet }), { error: notSet }).optional(),
        },
        { error: notSet },
      ),
      { error: notSet },
    ),
  },
  { error: notSet },
)

/**
 * The parts of a type the registry's own checks read without looking first.
 * A type that gets one wrong would otherwise stop start-up with a stack that
 * names no field.
 */
const recordTypesShape = z.array(
  z.looseObject(
    {
      name: textValue,
      description: textValue,
      statuses: textList,
      links: z.array(z.looseObject({ kind: textValue, targetType: textValue, label: textValue, inverseLabel: textValue }, { error: notSet }), { error: notSet }),
      sortableDateFields: textList.optional(),
      defaultSort: textValue.optional(),
      listColumns: textList.optional(),
      hiddenStatuses: textList.optional(),
      editorOnlyStatuses: textList.optional(),
      externalRefs: z.array(z.looseObject({ provider: textValue, objectType: textValue, label: textValue }, { error: notSet }), { error: notSet }).optional(),
      layout: layoutShape.optional(),
    },
    { error: notSet },
  ),
  { error: notSet },
)

/** Owners are always Persons, so an instance without the type could hold no owned record. */
function personProblems(declared: readonly RecordTypeDefinition[]): readonly string[] {
  return declared.some((type) => type.name === PERSON_RECORD_TYPE) ? [] : [`"${PERSON_RECORD_TYPE}" is not registered, and every owner is a Person`]
}

function checkRecordTypes(declared: readonly RecordTypeDefinition[], providers: readonly ExternalRefProviderDeclaration[]): RecordTypeRegistry {
  const shape = recordTypesShape.safeParse(declared)
  const problems = shape.success
    ? [...recordTypeProblems(declared, providers), ...personProblems(declared)]
    : shape.error.issues.map((issue) => [issue.path.join('.'), issue.message].filter((part) => part !== '').join(' '))

  if (problems.length > 0) {
    throw new InvalidInstanceError(`The instance's record types are invalid: ${problems.join('; ')}.`)
  }

  return createRecordTypeRegistry(declared, providers)
}

/** True for a file that is missing, not readable or a folder: Node gives each of those a `code`. */
function isFileSystemError(error: unknown): error is Error {
  return error instanceof Error && 'code' in error
}

/** True for a folder that is not there yet, or holds no journal and no migration. A migration with no journal is a lost journal. */
function isNewMigrationsFolder(folder: string): boolean {
  return !existsSync(journalPath(folder)) && (!existsSync(folder) || !readdirSync(folder).some((file) => file.endsWith('.sql')))
}

/**
 * Reads the journal at start-up, so a wrong path stops the server too and not
 * only the next `migrate`. Null when the instance declares no folder.
 */
function checkMigrationsFolder(declared: unknown, { allowNewMigrationsFolder = false }: CheckOptions): string | null {
  if (declared === undefined) {
    return null
  }

  if (typeof declared !== 'string' || !isAbsolute(declared)) {
    throw new InvalidInstanceError("The instance's migrationsFolder is invalid: it must be an absolute path.")
  }

  const path = journalPath(declared)

  try {
    if (allowNewMigrationsFolder && isNewMigrationsFolder(declared)) {
      return declared
    }

    parseJournal(path, readFileSync(path, 'utf8'))
  } catch (error: unknown) {
    if (error instanceof InvalidJournalError || isFileSystemError(error)) {
      throw new InvalidInstanceError(`The instance's migrationsFolder is invalid: it has no readable journal at ${path}.`, { cause: error })
    }

    throw error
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
export function checkServerInstance(declared: ServerInstance, options: CheckOptions = {}): CheckedServerInstance {
  const shape = z.looseObject({}, { error: notSet }).safeParse(declared)

  if (!shape.success) {
    throw new InvalidInstanceError(`The instance is invalid: it ${shape.error.issues.map((issue) => issue.message).join('; ')}.`)
  }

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
  const externalRefProviders = checkProviders(declared.externalRefProviders, { createProviders: options.createProviders ?? false })
  const recordTypes = collect(() => checkRecordTypes(declared.recordTypes, externalRefProviders.checked.declarations))
  const sections = collect(() => parseInstanceSections(declared.sections, { recordTypeNames: declaredTypeNames(declared.recordTypes) }))
  const migrationsFolder = collect(() => checkMigrationsFolder(declared.migrationsFolder, options))
  const extensions = collect(() => checkExtensions(declared.extensions, { hasMigrations: declared.migrationsFolder !== undefined }))

  if (externalRefProviders.problems.length > 0) {
    problems.push(`The instance's externalRefProviders are invalid: ${externalRefProviders.problems.join('; ')}.`)
  }

  if (problems.length > 0 || settings === undefined || recordTypes === undefined || sections === undefined || migrationsFolder === undefined || extensions === undefined) {
    throw new InvalidInstanceError(problems.join(' '))
  }

  return { settings, recordTypes, sections, migrationsFolder, extensions, externalRefProviders: externalRefProviders.checked }
}
