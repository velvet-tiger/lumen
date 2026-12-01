import { z } from 'zod'

import type { Actor } from '../actor.ts'
import type { WorkspaceService, WorkspaceView } from '../services/workspaces.ts'

/**
 * The `workspace_id` argument every workspace-scoped MCP tool takes (ADR-0016).
 *
 * There is no current workspace on MCP. Every workspace-scoped tool names its
 * workspace, for every credential, so a tool's input never changes shape when
 * a person joins or leaves a workspace. A tool gets the argument from its
 * scope (`scope: 'workspace'` in `mcpServer.ts`), which adds this shape and
 * resolves it. The tool registry refuses, at boot, a tool that declares
 * `workspace_id` in its own input.
 */

export const WORKSPACE_ID_ARGUMENT = 'workspace_id'

export const workspaceIdSchema = z
  .string()
  .min(1)
  .max(200)
  .describe('The id of the workspace to act in. Call workspaces_list to see the ids this credential can use.')

/** Added to a workspace tool's advertised input by its scope. */
export const workspaceArgumentShape = { [WORKSPACE_ID_ARGUMENT]: workspaceIdSchema } as const

/**
 * The one message for a workspace id the caller cannot use. An id that exists
 * but is out of reach gets the same words as one that does not exist, so the
 * answer never shows which workspaces exist.
 */
export const UNKNOWN_WORKSPACE_MESSAGE = 'No workspace with that id is available to this credential. Call workspaces_list to see the ones you can use.'

export type WorkspaceArgumentResolution =
  | { readonly kind: 'reached'; readonly workspace: WorkspaceView }
  | { readonly kind: 'refused'; readonly message: string }

/** Finds the workspace a tool named, in what the actor reaches now. Changes nothing. */
export async function resolveWorkspaceArgument(
  workspaces: Pick<WorkspaceService, 'listForActor'>,
  actor: Actor,
  workspaceId: string,
): Promise<WorkspaceArgumentResolution> {
  const reachable = await workspaces.listForActor(actor)
  const reached = reachable.find((candidate) => candidate.id === workspaceId)

  return reached === undefined ? { kind: 'refused', message: UNKNOWN_WORKSPACE_MESSAGE } : { kind: 'reached', workspace: reached }
}
