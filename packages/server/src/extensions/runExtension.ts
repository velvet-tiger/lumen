import { z } from 'zod'

import type { Caller } from '../actor.ts'
import type { Database } from '../db/connection.ts'
import { createExtensionData } from '../db/extensionData.ts'
import type { ScopedWorkspace } from '../db/workspaceScope.ts'
import { missingProvenanceIssues, provenanceShape } from '../records/provenance.ts'
import type { Provenance } from '../records/provenance.ts'
import { toRecordIssues } from '../records/recordRules.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import type { ExtensionContext, ExtensionOutcome } from './extension.ts'
import type { CheckedExtension, CheckedOperation } from './extensionChecks.ts'
import type { ExtensionCoreServices } from './extensionCore.ts'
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
  readonly run: (operation: CheckedOperation, request: OperationRequest) => Promise<ExtensionOutcome<unknown>>
}

export interface ExtensionDependencies extends ExtensionCoreServices {
  readonly db: Database
}

type Refused = Extract<ExtensionOutcome<never>, { readonly kind: 'refused' }>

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
function assertAnswerable(extension: CheckedExtension, { operation: { declared } }: CheckedOperation, outcome: ExtensionOutcome<unknown>): ExtensionOutcome<unknown> {
  if (outcome.kind === 'ok') {
    return outcome
  }

  if (outcome.kind === 'refused' && (isCoreRefusal(outcome.refusal) || Object.hasOwn(declared.refusals ?? {}, outcome.refusal))) {
    return outcome
  }

  // The code is left out of the message: an undeclared one may hold anything.
  throw new Error(`Extension "${extension.namespace}", operation "${declared.name}", answered with a refusal it does not declare`)
}

async function runOperation(dependencies: ExtensionDependencies, extension: CheckedExtension, checked: CheckedOperation, request: OperationRequest): Promise<ExtensionOutcome<unknown>> {
  const { workspace, signal } = request
  const { access } = checked.operation.declared

  if (!operationAllows(checked, workspace.role)) {
    return { kind: 'refused', refusal: 'forbidden' }
  }

  const provenance = access === 'read' ? { kind: 'ok' as const, value: {} } : readProvenance(request.caller, request.provenance)

  if (provenance.kind === 'refused') {
    return provenance
  }

  const prepared = await checked.operation.prepare(request.input)

  if (prepared.kind === 'invalid') {
    return { kind: 'refused', refusal: 'invalid_input', issues: prepared.issues }
  }

  return extension.handle.permit(request.caller, { access, signal }, async (caller) => {
    const context = {
      caller,
      workspace: { id: workspace.id, slug: workspace.slug, name: workspace.name, role: workspace.role },
      signal,
      provenance: provenance.value,
      data: createExtensionData(dependencies, {
        namespace: extension.namespace,
        tables: extension.tables,
        caller,
        workspace,
        allows: (role) => operationAllows(checked, role),
        writes: access === 'write' ? { signal } : null,
      }),
    } satisfies ExtensionContext

    return assertAnswerable(extension, checked, await prepared.run(context))
  })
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
