import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { createWorkspaceService } from '../services/workspaces.ts'
import type { WorkspaceService } from '../services/workspaces.ts'
import { createTestAuth } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { recordCaller } from '../testing/records.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'
import { checkMcpTools, defineMcpTool } from './mcpServer.ts'
import type { McpTool } from './mcpServer.ts'
import { UNKNOWN_WORKSPACE_MESSAGE, resolveWorkspaceArgument, workspaceArgumentShape } from './workspaceArgument.ts'

/**
 * The `workspace_id` argument (ADR-0016) and the boot checks on the tool list.
 * Resolving runs against real Postgres through the workspace service.
 */

let database: TestDatabase
let workspaces: WorkspaceService

beforeAll(async () => {
  database = await connectTestDatabase()
  workspaces = createWorkspaceService({
    db: database.db,
    changes: createTestAuth(database.db, silentLogger).workspaces,
    logger: silentLogger,
    allowedDomains: [],
    now: () => new Date(),
  })
})

afterAll(async () => {
  await database.close()
})

function toolWith(name: string, inputShape: z.ZodRawShape): McpTool {
  return defineMcpTool({
    name,
    title: name,
    description: name,
    inputShape,
    outputShape: {},
    readOnly: true,
    run: () => Promise.resolve({ kind: 'ok', value: {} }),
  })
}

describe('the workspace_id argument', () => {
  it('refuses a missing or empty id before the tool runs', () => {
    const schema = z.object(workspaceArgumentShape).strict()

    expect(schema.safeParse({}).success).toBe(false)
    expect(schema.safeParse({ workspace_id: '' }).success).toBe(false)
    expect(schema.safeParse({ workspace_id: 'abc' }).success).toBe(true)
  })

  it('resolves a reachable id, and gives unknown and unreachable ids the same message', async () => {
    const caller = await recordCaller(database.db, 'wsarg')
    const mine = await createTestWorkspace(database.db, 'wsarg-mine')
    const theirs = await createTestWorkspace(database.db, 'wsarg-theirs')
    // The database requires an owner before any other member.
    const owner = await recordCaller(database.db, 'wsarg-owner')
    await addMembership(database.db, mine.id, owner.actor.account.id, 'owner')
    await addMembership(database.db, theirs.id, owner.actor.account.id, 'owner')
    await addMembership(database.db, mine.id, caller.actor.account.id, 'viewer')

    const reached = await resolveWorkspaceArgument(workspaces, caller.actor, mine.id)
    expect(reached).toEqual({ kind: 'reached', workspace: { ...mine, role: 'viewer' } })

    const unreachable = await resolveWorkspaceArgument(workspaces, caller.actor, theirs.id)
    const unknown = await resolveWorkspaceArgument(workspaces, caller.actor, randomUUID())
    expect(unreachable).toEqual({ kind: 'refused', message: UNKNOWN_WORKSPACE_MESSAGE })
    expect(unknown).toEqual(unreachable)
  })
})

describe('checkMcpTools', () => {
  it('throws on two tools with one name', () => {
    expect(() => checkMcpTools([toolWith('workspaces_list', {}), toolWith('workspaces_list', {})])).toThrow('registered twice')
  })

  it('throws on a tool that declares workspace_id itself, and accepts one that uses the shared shape', () => {
    expect(() => checkMcpTools([toolWith('own_workspace_id', { workspace_id: z.string() })])).toThrow('declares workspace_id itself')
    expect(checkMcpTools([toolWith('shared_workspace_id', { ...workspaceArgumentShape })])).toHaveLength(1)
  })
})
