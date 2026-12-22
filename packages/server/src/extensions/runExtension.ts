import { z } from 'zod'

import { accountIdOf } from '../actor.ts'
import type { Caller } from '../actor.ts'
import type { Database } from '../db/connection.ts'
import { createExtensionData } from '../db/extensionData.ts'
import { findPostgresError } from '../db/workspaceConstraints.ts'
import type { ScopedWorkspace } from '../db/workspaceScope.ts'
import { missingProvenanceIssues, provenanceShape } from '../records/provenance.ts'
import type { Provenance } from '../records/provenance.ts'
import { toRecordIssues } from '../records/recordRules.ts'
import { findTextProblem } from '../records/textRules.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import type { AnyOutcome, ExtensionWriteContext } from './extension.ts'
import type { CheckedExtension, CheckedOperation } from './extensionChecks.ts'
import type { ExtensionCoreServices } from './extensionCore.ts'
import { ExtensionCaller, runOperationLife } from './operationLife.ts'
import type { OperationLife } from './operationLife.ts'
import { isCoreRefusal } from './refusals.ts'

/**
 * Runs an extension's operations (VEL-762, ADR-0033). The REST routes and the
 * MCP tools both call `run`, so the role, the provenance, the input and the
 * refusal codes are checked once, in the same order, for either.
 */

export interface OperationRequest {
  readonly caller: Caller
  /** One the caller reaches. The surface resolved it. */
  readonly workspace: ScopedWorkspace
  readonly signal: AbortSignal
  /** As sent, before any check. Empty for a read. */
  readonly provenance: { readonly summary?: unknown; readonly sources?: unknown }
  /** As sent, without the workspace and the provenance. */
  readonly input: unknown
}

export interface RunningExtension {
  readonly namespace: string
  readonly operations: readonly CheckedOperation[]
  readonly run: (operation: CheckedOperation, request: OperationRequest) => Promise<AnyOutcome>
}

export interface ExtensionDependencies extends ExtensionCoreServices {
  readonly db: Database
}

type Refused = Extract<AnyOutcome, { readonly kind: 'refused' }>

/** True when `role` is enough for the operation. Pure. */
export function operationAllows({ operation: { declared } }: CheckedOperation, role: WorkspaceRole): boolean {
  if (declared.role === 'owner') {
    return role === 'owner'
  }

  return declared.access === 'read' || role === 'owner' || role === 'editor'
}

const sentProvenanceSchema = z.object({ summary: z.string().optional(), sources: z.array(z.string()).optional() }).strict()
const provenanceSchema = z.object(provenanceShape).strict()

/** The provenance to hand the operation. A write on a surface that needs one is refused without it (decision 63). */
function readProvenance(caller: Caller, sent: OperationRequest['provenance']): { readonly kind: 'ok'; readonly value: Provenance } | Refused {
  const problem = findTextProblem(sent)

  if (problem !== null) {
    return { kind: 'refused', refusal: 'invalid_input', issues: [problem] }
  }

  const shape = sentProvenanceSchema.safeParse(sent)

  if (!shape.success) {
    return { kind: 'refused', refusal: 'invalid_input', issues: toRecordIssues(shape.error, null) }
  }

  const missing = missingProvenanceIssues(caller.surface, shape.data)

  if (missing.length > 0) {
    return { kind: 'refused', refusal: 'provenance_required', issues: missing }
  }

  const parsed = provenanceSchema.safeParse(shape.data)

  return parsed.success ? { kind: 'ok', value: parsed.data } : { kind: 'refused', refusal: 'invalid_input', issues: toRecordIssues(parsed.error, null) }
}

/** Passes on an outcome core can answer with. Anything else is a bug in the extension, so it throws. */
function assertAnswerable(extension: CheckedExtension, { operation: { declared } }: CheckedOperation, outcome: AnyOutcome): AnyOutcome {
  if (outcome.kind === 'ok') {
    return outcome
  }

  if (outcome.kind === 'refused' && (isCoreRefusal(outcome.refusal) || Object.hasOwn(declared.refusals ?? {}, outcome.refusal))) {
    return outcome
  }

  // The code is left out of the message: an undeclared one may hold anything.
  throw new Error(`Extension "${extension.namespace}", operation "${declared.name}", answered with a refusal it does not declare`)
}

/**
 * Postgres's codes for a value its column cannot hold: text too long, a number
 * out of range, an impossible date, and text that is not a value of the type.
 */
const UNSTORABLE_VALUE_CODES: ReadonlySet<string> = new Set(['22001', '22003', '22007', '22008', '22021', '22P02', '22P03', '22P04', '22P05'])

/** Postgres's code when it refused a value rather than failed. The value passed the operation's input schema, so the caller can still fix it. */
function unstorableValueCode(error: unknown): string | null {
  const code = findPostgresError(error)?.code

  return code !== undefined && UNSTORABLE_VALUE_CODES.has(code) ? code : null
}

function contextOf(dependencies: ExtensionDependencies, extension: CheckedExtension, checked: CheckedOperation, life: OperationLife, provenance: Provenance): ExtensionWriteContext {
  const { caller, workspace, signal } = life

  return {
    caller: new ExtensionCaller(life),
    accountId: accountIdOf(caller.actor),
    surface: caller.surface,
    workspace: { id: workspace.id, slug: workspace.slug, name: workspace.name, role: workspace.role },
    signal,
    provenance,
    data: createExtensionData(dependencies, {
      namespace: extension.namespace,
      tables: extension.tables,
      life,
      allows: (role) => operationAllows(checked, role),
    }),
  }
}

async function runOperation(dependencies: ExtensionDependencies, extension: CheckedExtension, checked: CheckedOperation, request: OperationRequest): Promise<AnyOutcome> {
  const { caller, workspace, signal } = request
  const { access, name } = checked.operation.declared

  if (!operationAllows(checked, workspace.role)) {
    return { kind: 'refused', refusal: 'forbidden' }
  }

  const provenance = access === 'read' ? { kind: 'ok' as const, value: {} } : readProvenance(caller, request.provenance)

  if (provenance.kind === 'refused') {
    return provenance
  }

  const prepared = await checked.operation.prepare(request.input)

  if (prepared.kind === 'invalid') {
    return { kind: 'refused', refusal: 'invalid_input', issues: prepared.issues }
  }

  try {
    const outcome = await runOperationLife({ caller, workspace, access, signal }, (life) => prepared.run(contextOf(dependencies, extension, checked, life, provenance.value)))

    return assertAnswerable(extension, checked, outcome)
  } catch (error: unknown) {
    const code = unstorableValueCode(error)

    if (code === null) {
      throw error
    }

    // Logged, because the value may be the extension's own and not the caller's.
    dependencies.logger.warn('extension: the database refused a value', { extension: extension.namespace, operation: name, workspaceId: workspace.id, code })

    return { kind: 'refused', refusal: 'invalid_input', issues: [{ path: '', message: 'A value is too large or not one the database can hold' }] }
  }
}

/** Connects each checked extension to core's services. Once per check: a second call throws. */
export function startExtensions(extensions: readonly CheckedExtension[], dependencies: ExtensionDependencies): readonly RunningExtension[] {
  return extensions.map((extension) => {
    extension.handle.start(dependencies)

    return {
      namespace: extension.namespace,
      operations: extension.operations,
      run: (operation, request) => runOperation(dependencies, extension, operation, request),
    }
  })
}
