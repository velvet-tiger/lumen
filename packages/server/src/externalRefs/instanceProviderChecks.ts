import { z } from 'zod'

import { InvalidInstanceError } from '../instance/invalidInstance.ts'
import { firstRepeated, notSet, visibleName } from '../instance/schemaRules.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'
import { createGuardedProvider } from './guardedProvider.ts'
import { createProviderCoreHandle, InstanceProvider } from './instanceProvider.ts'
import type { ExternalRefProviderCore, InstanceProviderMethods, InstanceProviderSpec } from './instanceProvider.ts'
import { KELPIE_PROVIDER_NAME } from './kelpieProvider.ts'
import { createExternalRefProviderRegistry, InvalidExternalRefProviderError } from './provider.ts'
import type { ExternalRefProvider, ExternalRefProviderDeclaration } from './provider.ts'

/**
 * The start-up check of an instance's external reference providers (VEL-763).
 * It names every problem it finds, so a person fixes them in one go.
 */

export interface CheckedProviders {
  /** What each listed provider is, in the instance's order, Kelpie included. */
  readonly declarations: readonly ExternalRefProviderDeclaration[]
  /** True when the instance lists `KELPIE_PROVIDER`. */
  readonly kelpie: boolean
  /** Connects the instance's own providers to core and gives them back, wrapped. Once, and only when the check created them. */
  readonly startOwn: (core: ExternalRefProviderCore) => readonly ExternalRefProvider[]
}

const NAME_MAX_CHARACTERS = 50
/** The names `external_ref` can store. */
const NAME = /^[a-z][a-z_]{0,49}$/u

const name = z.string({ error: notSet }).regex(NAME, `must be 1 to ${NAME_MAX_CHARACTERS} lower-case letters and underscores, starting with a letter`)

const declarationSchema = z.strictObject(
  {
    name,
    displayName: visibleName(NAME_MAX_CHARACTERS),
    objectTypes: z
      .array(z.strictObject({ name, displayName: visibleName(NAME_MAX_CHARACTERS), contacts: z.boolean({ error: notSet }).optional() }, { error: notSet }), { error: notSet })
      .min(1, 'is empty'),
    searchable: z.boolean({ error: notSet }),
  },
  { error: notSet },
)

const isFunction = (value: unknown): boolean => typeof value === 'function'

/** Loose, so an author may give an instance of a class. Only these four are ever called. */
const methodsSchema = z.looseObject(
  {
    parseAddress: z.custom<unknown>(isFunction, 'is not a function'),
    fetch: z.custom<unknown>(isFunction, 'is not a function'),
    search: z.custom<unknown>(isFunction, 'is not a function').optional(),
    contacts: z.custom<unknown>(isFunction, 'is not a function').optional(),
  },
  { error: notSet },
)

function shapeProblems(error: z.ZodError): readonly string[] {
  return error.issues.map((issue) => [issue.path.join('.'), issue.message].filter((part) => part !== '').join(' '))
}

type OwnStart = (core: ExternalRefProviderCore) => ExternalRefProvider

interface ProviderCheck {
  readonly declaration: ExternalRefProviderDeclaration | null
  readonly kelpie: boolean
  /** Null for Kelpie, and for a provider that was not created. */
  readonly start: OwnStart | null
  readonly problems: readonly string[]
}

function refusedProvider(problems: readonly string[], declaration: ExternalRefProviderDeclaration | null = null): ProviderCheck {
  return { declaration, kelpie: false, start: null, problems }
}

/** Runs the instance's own `create`, so anything it throws becomes a message. */
function createMethods(create: InstanceProviderSpec['create'], core: ExternalRefProviderCore): InstanceProviderMethods {
  let methods: InstanceProviderMethods

  try {
    methods = create(core)
  } catch (error: unknown) {
    throw new InvalidInstanceError(`create failed: ${error instanceof InvalidInstanceError ? error.message : safeErrorMessage(error)}`, { cause: error })
  }

  const shape = methodsSchema.safeParse(methods)

  if (!shape.success) {
    throw new InvalidInstanceError(`create gave the wrong methods: ${shapeProblems(shape.error).join('; ')}`)
  }

  return methods
}

/** Creates a provider and checks it does what its declaration says. */
function createOwn(declaration: ExternalRefProviderDeclaration, create: InstanceProviderSpec['create']): ProviderCheck {
  const handle = createProviderCoreHandle()

  try {
    const methods = createMethods(create, handle.core)
    const provider = createGuardedProvider({ declaration, methods, logger: handle.core.logger })
    createExternalRefProviderRegistry([provider])

    return {
      declaration,
      kelpie: false,
      problems: [],
      start: (core) => {
        handle.start(core)
        return provider
      },
    }
  } catch (error: unknown) {
    if (error instanceof InvalidInstanceError || error instanceof InvalidExternalRefProviderError) {
      return refusedProvider([error.message], declaration)
    }

    throw error
  }
}

function checkProvider(listed: unknown, createProviders: boolean): ProviderCheck {
  const parts = InstanceProvider.partsOf(listed)

  if (parts === null) {
    return refusedProvider(['was not made with defineExternalRefProvider'])
  }

  if (parts.kind === 'kelpie') {
    return { declaration: parts.declaration, kelpie: true, start: null, problems: [] }
  }

  const shape = declarationSchema.safeParse(parts.declaration)

  if (!shape.success) {
    return refusedProvider(shapeProblems(shape.error).map((problem) => `declaration ${problem}`))
  }

  const { objectTypes, ...declared } = shape.data
  const declaration: ExternalRefProviderDeclaration = {
    ...declared,
    objectTypes: objectTypes.map(({ contacts = false, ...objectType }) => ({ ...objectType, contacts })),
  }
  const repeated = firstRepeated(objectTypes.map((objectType) => objectType.name))
  const problems = [
    ...(declaration.name === KELPIE_PROVIDER_NAME ? [`the name "${KELPIE_PROVIDER_NAME}" is core's. List KELPIE_PROVIDER to use Kelpie`] : []),
    ...(repeated === undefined ? [] : [`the object type "${repeated}" is declared twice`]),
    ...(isFunction(parts.create) ? [] : ['create is not a function']),
  ]

  if (problems.length > 0) {
    return refusedProvider(problems, declaration)
  }

  return createProviders ? createOwn(declaration, parts.create) : { declaration, kelpie: false, start: null, problems }
}

/**
 * Checks what an instance lists as `externalRefProviders`. `create` runs only
 * when `createProviders` is true, which the web service asks for: the worker
 * and the commands never call a provider of the instance's own.
 *
 * Gives back the providers and the problems together, so the record types are
 * still checked against the declarations that can be read.
 */
export function checkProviders(declared: unknown, { createProviders }: { readonly createProviders: boolean }): { readonly checked: CheckedProviders; readonly problems: readonly string[] } {
  const listed: readonly unknown[] = Array.isArray(declared) ? declared : []
  const checks = listed.map((provider) => checkProvider(provider, createProviders))
  const declarations = checks.flatMap((check) => (check.declaration === null ? [] : [check.declaration]))
  const repeated = firstRepeated(declarations.map((declaration) => declaration.name))
  const starts = checks.flatMap((check) => (check.start === null ? [] : [check.start]))

  return {
    checked: {
      declarations,
      kelpie: checks.some((check) => check.kelpie),
      startOwn: (core) => {
        if (!createProviders) {
          throw new Error('The instance was checked without createProviders, so its own providers cannot start')
        }

        return starts.map((start) => start(core))
      },
    },
    problems: [
      ...(declared === undefined || Array.isArray(declared) ? [] : ['they must be a list']),
      ...checks.flatMap((check, index) => check.problems.map((problem) => `${check.declaration === null ? `provider ${index + 1}` : `provider "${check.declaration.name}"`}: ${problem}`)),
      ...(repeated === undefined ? [] : [`the name "${repeated}" is used twice`]),
    ],
  }
}
