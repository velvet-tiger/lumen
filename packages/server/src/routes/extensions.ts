import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'

import type { ExtensionOutcome } from '../extensions/extension.ts'
import type { CheckedOperation } from '../extensions/extensionChecks.ts'
import { readQueryValues } from '../extensions/queryFields.ts'
import { CORE_REFUSAL_STATUSES, isCoreRefusal } from '../extensions/refusals.ts'
import type { OperationRequest, RunningExtension } from '../extensions/runExtension.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import type { WorkspaceService, WorkspaceView } from '../services/workspaces.ts'
import { invalidRequest, noStore, readBody, requireSameOriginForCookies, slugSchema } from './requestRules.ts'
import { requireCaller, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'

/**
 * The REST routes of an instance's extensions (VEL-762, ADR-0033), built from
 * their operations:
 *
 *   <method> /v1/ext/<namespace>/workspaces/:slug<path>
 *
 * Like the record routes: a live session or an API key, no caching, and a
 * change made with the session cookie must come from Lumen's origin. A
 * workspace the caller cannot reach answers 404, the same as one that does not
 * exist, before the input is read.
 *
 * A read takes its input from the path and the query string. A write takes a
 * JSON body, which may be left out when it would be empty, and may carry
 * `summary` and `sources` as the record routes do. An answer is the
 * operation's own value, with 200.
 */

export const EXTENSIONS_PATH = '/v1/ext'

/** The largest body of an extension's write. */
export const EXTENSION_REQUEST_MAX_BYTES = 64 * 1024

export interface ExtensionRouteDependencies extends SessionCheckDependencies {
  readonly extensions: readonly RunningExtension[]
  readonly workspaces: Pick<WorkspaceService, 'listForActor'>
}

type Env = { Variables: SessionVariables }

type RequestInput =
  | { readonly kind: 'input'; readonly input: unknown; readonly provenance: OperationRequest['provenance'] }
  | { readonly kind: 'invalid'; readonly issues: readonly RecordIssue[] }
  /** The body is not a JSON object. */
  | { readonly kind: 'unreadable' }

const SENT_TWICE = 'Is in the path. Send it once'

/** A read's input. Text is converted by the field's declared type. A parameter nothing declares goes through as it is, and the strict schema refuses it. */
function queryInput(c: Context, { queryFields }: CheckedOperation, path: Readonly<Record<string, string>>): RequestInput {
  const params = new URL(c.req.url).searchParams
  const input = new Map<string, unknown>(Object.entries(path))
  const issues: RecordIssue[] = []

  for (const name of new Set(params.keys())) {
    const values = params.getAll(name)
    const read = readQueryValues(queryFields.get(name) ?? { type: 'string', many: false }, values)

    if (Object.hasOwn(path, name)) {
      issues.push({ path: name, message: SENT_TWICE })
    } else if (read === null) {
      issues.push({ path: name, message: 'Takes one value' })
    } else {
      input.set(name, read.value)
    }
  }

  return issues.length > 0 ? { kind: 'invalid', issues } : { kind: 'input', input: Object.fromEntries(input), provenance: {} }
}

const bodySchema = z.record(z.string(), z.unknown())

/** A write's input: its JSON body and the path, with the provenance taken out. */
async function bodyInput(c: Context, path: Readonly<Record<string, string>>): Promise<RequestInput> {
  const body = (await c.req.text()) === '' ? {} : await readBody(c, bodySchema)

  if (body === null) {
    return { kind: 'unreadable' }
  }

  const repeated = Object.keys(path).filter((name) => Object.hasOwn(body, name))

  if (repeated.length > 0) {
    return { kind: 'invalid', issues: repeated.map((name) => ({ path: name, message: SENT_TWICE })) }
  }

  const { summary, sources, ...input } = body

  return {
    kind: 'input',
    input: { ...input, ...path },
    provenance: { ...(summary === undefined ? {} : { summary }), ...(sources === undefined ? {} : { sources }) },
  }
}

/** The path's own parameters, without the workspace's slug, which start-up keeps for core. */
function pathInput(c: Context<Env>): Readonly<Record<string, string>> {
  const { slug: _slug, ...path } = c.req.param()

  return path
}

function respond({ operation }: CheckedOperation, outcome: ExtensionOutcome<unknown>): Response {
  if (outcome.kind === 'ok') {
    return Response.json(outcome.value ?? null)
  }

  const { refusal, issues = [] } = outcome
  const status = isCoreRefusal(refusal) ? CORE_REFUSAL_STATUSES[refusal] : operation.declared.refusals?.[refusal]

  if (status === undefined) {
    throw new Error('An extension answered with a refusal that has no status')
  }

  return Response.json(issues.length === 0 ? { error: refusal } : { error: refusal, issues }, { status })
}

async function reachWorkspace({ workspaces }: ExtensionRouteDependencies, c: Context<Env>): Promise<WorkspaceView | null> {
  const slug = slugSchema.safeParse(c.req.param('slug'))

  if (!slug.success) {
    return null
  }

  const reachable = await workspaces.listForActor(c.get('actor'))

  return reachable.find((candidate) => candidate.slug === slug.data) ?? null
}

async function handle(dependencies: ExtensionRouteDependencies, extension: RunningExtension, checked: CheckedOperation, c: Context<Env>): Promise<Response> {
  const workspace = await reachWorkspace(dependencies, c)

  if (workspace === null) {
    return respond(checked, { kind: 'refused', refusal: 'not_found' })
  }

  const path = pathInput(c)
  const read = checked.operation.declared.route.method === 'GET' ? queryInput(c, checked, path) : await bodyInput(c, path)

  if (read.kind === 'unreadable') {
    return invalidRequest(c)
  }

  if (read.kind === 'invalid') {
    return respond(checked, { kind: 'refused', refusal: 'invalid_input', issues: read.issues })
  }

  const outcome = await extension.run(checked, {
    caller: { actor: c.get('actor'), surface: surfaceOf(c.get('credential')) },
    workspace,
    signal: c.req.raw.signal,
    provenance: read.provenance,
    input: read.input,
  })

  return respond(checked, outcome)
}

/** Fixed segments before parameters, so `/shifts/today` is reached whichever order it and `/shifts/:id` are declared in. */
function byFixedSegmentsFirst(one: CheckedOperation, other: CheckedOperation): number {
  const key = ({ operation }: CheckedOperation) => operation.declared.route.path.replace(/:[^/]+/gu, '~')
  const [first, second] = [key(one), key(other)]

  return first === second ? 0 : first < second ? -1 : 1
}

export function extensionRoutes(dependencies: ExtensionRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const limitBody = bodyLimit({ maxSize: EXTENSION_REQUEST_MAX_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) })

  for (const extension of dependencies.extensions) {
    const base = `${EXTENSIONS_PATH}/${extension.namespace}`

    routes.use(`${base}/*`, noStore, requireCaller(dependencies), requireSameOriginForCookies(dependencies.publicOrigin), limitBody)

    for (const checked of extension.operations.toSorted(byFixedSegmentsFirst)) {
      const { method, path } = checked.operation.declared.route

      routes.on(method, `${base}/workspaces/:slug${path}`, (c) => handle(dependencies, extension, checked, c))
    }
  }

  return routes
}
