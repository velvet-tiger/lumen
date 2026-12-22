import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server'
import { z } from 'zod'

import type { AnyOutcome } from '../../extensions/extension.ts'
import type { CheckedOperation } from '../../extensions/extensionChecks.ts'
import type { OperationRequest, RunningExtension } from '../../extensions/runExtension.ts'
import type { CoreRefusal } from '../../extensions/refusals.ts'
import { settleWorkspaceTool } from '../mcpServer.ts'
import type { McpTool, McpToolOutcome } from '../mcpServer.ts'
import { WORKSPACE_ID_ARGUMENT, workspaceArgumentShape } from '../workspaceArgument.ts'
import { provenanceArguments } from './recordAnswers.ts'

/**
 * The MCP tools of an instance's extensions (VEL-762, ADR-0033), built from
 * the operations that ask for one. A tool goes through the same wrapper as
 * core's: it takes `workspace_id`, a write takes `change_summary` and
 * `sources`, and a failure is logged and told to the agent as `internal_error`.
 *
 * The operation parses its own input, as it does for its route. So this only
 * takes core's arguments out, and an input it refuses reads the same on both.
 */

/** A tool call taken apart: what core asked for, and the operation's input as sent. */
interface ToolArguments {
  readonly workspaceId: string
  readonly provenance: OperationRequest['provenance']
  readonly input: Readonly<Record<string, unknown>>
}

const readArgumentsSchema = z.looseObject(workspaceArgumentShape).transform(
  ({ [WORKSPACE_ID_ARGUMENT]: workspaceId, ...input }): ToolArguments => ({ workspaceId, provenance: {}, input }),
)

const writeArgumentsSchema = z.looseObject({ ...workspaceArgumentShape, ...provenanceArguments }).transform(
  ({ [WORKSPACE_ID_ARGUMENT]: workspaceId, change_summary: summary, sources, ...input }): ToolArguments => ({ workspaceId, provenance: { summary, sources }, input }),
)

/**
 * The schema the SDK lists and parses with. It lists every argument, and
 * parses core's own only: parsing the operation's here too would run its
 * transforms twice.
 */
function toolSchema({ operation: { declared } }: CheckedOperation): StandardSchemaWithJSON<unknown, ToolArguments> {
  const isRead = declared.access === 'read'
  const listed = z.object({ ...workspaceArgumentShape, ...declared.input, ...(isRead ? {} : provenanceArguments) }).strict()
  const parsed: z.ZodType<ToolArguments> = isRead ? readArgumentsSchema : writeArgumentsSchema

  return {
    '~standard': { version: 1, vendor: 'lumen', validate: parsed['~standard'].validate, jsonSchema: listed['~standard'].jsonSchema },
  }
}

/** Words for the codes an operation answers of itself. A code passed on from one of core's services goes as it is, with its issues. */
const CORE_REFUSAL_WORDS: Readonly<Partial<Record<CoreRefusal, string>>> = {
  not_found: 'Nothing with that id is available to this credential in this workspace.',
  forbidden: 'This credential may not do that in this workspace. Writing needs an editor key, used by a person who is an editor or owner there.',
  invalid_input: 'The arguments are not valid.',
  conflict: 'The change does not fit what is stored now. Read it again before trying again.',
  provenance_required: 'Every write over MCP needs change_summary, saying what the change does, and sources, at least one real URL, file path or ticket id it is based on.',
  cancelled: 'The request was cancelled or ran out of time before the change was saved, so nothing was saved. Read it again before trying again.',
}

const WORDS: ReadonlyMap<string, string> = new Map(Object.entries(CORE_REFUSAL_WORDS))

/** The tool error for a refusal: the code, core's sentence for its own codes, then each issue. Pure. */
function refusalText({ refusal, issues = [] }: Extract<AnyOutcome, { readonly kind: 'refused' }>): string {
  const words = WORDS.get(refusal)
  const listed = issues.map(({ path, message }) => {
    const name = path === 'summary' ? 'change_summary' : path

    return name === '' ? message : `${name}: ${message}`
  })

  return [words === undefined ? refusal : `${refusal}: ${words}`, listed.join('; ')].filter((part) => part !== '').join(' ')
}

function toolOutcome(outcome: AnyOutcome): McpToolOutcome<unknown> {
  return outcome.kind === 'ok' ? { kind: 'ok', value: outcome.value ?? null } : { kind: 'refused', message: refusalText(outcome) }
}

function extensionTool(extension: RunningExtension, checked: CheckedOperation, words: { readonly title: string; readonly description: string }): McpTool {
  const { declared } = checked.operation
  const readOnly = declared.access === 'read'
  const inputSchema = toolSchema(checked)

  return {
    name: checked.toolName,
    declaredShape: declared.input,
    readOnly,
    register: (server, context) => {
      server.registerTool(checked.toolName, { ...words, inputSchema, annotations: { readOnlyHint: readOnly } }, ({ workspaceId, provenance, input }) =>
        settleWorkspaceTool(checked.toolName, context, workspaceId, async ({ caller, workspace, signal }) =>
          toolOutcome(await extension.run(checked, { caller, workspace, signal, provenance, input })),
        ),
      )
    },
  }
}

export function extensionTools(extensions: readonly RunningExtension[]): readonly McpTool[] {
  return extensions.flatMap((extension) =>
    extension.operations.flatMap((checked) => {
      const { tool } = checked.operation.declared

      return tool === undefined ? [] : [extensionTool(extension, checked, tool)]
    }),
  )
}
