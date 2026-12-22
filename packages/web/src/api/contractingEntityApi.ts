import { z } from 'zod'

import { callApiFor } from './request.ts'
import type { ApiResult } from './request.ts'

/**
 * The contracting entity routes the UI uses (`packages/server/src/routes/contractingEntities.ts`
 * and `packages/server/src/routes/admin.ts`, ADR-0025). Anyone signed in reads the
 * list. Only a platform admin changes it; anyone else is answered 404.
 */

const contractingEntitySchema = z.object({
  id: z.string().min(1),
  key: z.string().min(1),
  name: z.string().min(1),
  archived: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})

export type ContractingEntity = Readonly<z.infer<typeof contractingEntitySchema>>

const listSchema = z.object({ contractingEntities: z.array(contractingEntitySchema).readonly() })
const oneSchema = z.object({ contractingEntity: contractingEntitySchema })

const LIST_PATH = '/v1/contracting-entities'
const ADMIN_PATH = '/v1/admin/contracting-entities'

function adminPath(id: string): string {
  return `${ADMIN_PATH}/${encodeURIComponent(id)}`
}

/** Every entry by name. Archived ones only with `includeArchived`. */
export async function fetchContractingEntities(includeArchived: boolean, signal: AbortSignal): Promise<ApiResult<readonly ContractingEntity[]>> {
  const result = await callApiFor({ method: 'GET', url: `${LIST_PATH}${includeArchived ? '?includeArchived=true' : ''}`, signal }, listSchema)

  return result.kind === 'ok' ? { ...result, value: result.value.contractingEntities } : result
}

async function oneEntry(result: Promise<ApiResult<z.infer<typeof oneSchema>>>): Promise<ApiResult<ContractingEntity>> {
  const answered = await result

  return answered.kind === 'ok' ? { ...answered, value: answered.value.contractingEntity } : answered
}

export function createContractingEntity(key: string, name: string): Promise<ApiResult<ContractingEntity>> {
  return oneEntry(callApiFor({ method: 'POST', url: ADMIN_PATH, body: { key, name } }, oneSchema))
}

export function renameContractingEntity(id: string, name: string): Promise<ApiResult<ContractingEntity>> {
  return oneEntry(callApiFor({ method: 'PATCH', url: adminPath(id), body: { name } }, oneSchema))
}

export function moveContractingEntity(id: string, to: 'archive' | 'restore'): Promise<ApiResult<ContractingEntity>> {
  return oneEntry(callApiFor({ method: 'POST', url: `${adminPath(id)}/${to}` }, oneSchema))
}
