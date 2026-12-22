import { fetchContractingEntities } from '../api/contractingEntityApi.ts'
import { fetchTags } from '../api/tagApi.ts'
import type { Tag } from '../api/tagApi.ts'
import { useApiRead } from '../api/useApiRead.ts'
import type { ReadState } from '../api/useApiRead.ts'
import type { Workspace } from '../session/session.ts'
import { describeType, fetchOwnerCandidates } from './recordApi.ts'
import type { DescribedType, OwnerCandidate } from './recordApi.ts'
import { fieldControls, needsContractingEntities, withContractingEntities } from './fieldControls.ts'
import type { FieldControl } from './fieldControls.ts'
import { HIDDEN_OWNER_LABEL } from './recordLabels.ts'

/** A type as the screens use it: the description and its fields as controls. */
export interface LoadedType {
  readonly described: DescribedType
  readonly controls: readonly FieldControl[]
}

/**
 * Reads a type's description once per type name. A type with a field that
 * holds contracting entities also reads the list, archived entries included,
 * so a record that holds an archived one still shows its name.
 */
export function useRecordType(typeName: string): ReadState<LoadedType> {
  const { state } = useApiRead(async (signal) => {
    const result = await describeType(typeName, signal)

    if (result.kind !== 'ok') {
      return result
    }

    const controls = fieldControls(result.value.type.fieldsSchema)

    if (!needsContractingEntities(controls)) {
      return { ...result, value: { described: result.value, controls } }
    }

    const entities = await fetchContractingEntities(true, signal)

    return entities.kind === 'ok' ? { ...entities, value: { described: result.value, controls: withContractingEntities(controls, entities.value) } } : entities
  }, typeName)

  return state
}

/** The Persons in this workspace the person may choose as an owner, read once per workspace. */
export function useOwnerCandidates(workspaceSlug: string): ReadState<readonly OwnerCandidate[]> {
  return useApiRead((signal) => fetchOwnerCandidates(workspaceSlug, signal), `owner-candidates:${workspaceSlug}`).state
}

/** The workspace's tags, archived ones included, read once per workspace. Pickers offer only the current ones. */
export function useWorkspaceTags(workspaceSlug: string): ReadState<readonly Tag[]> {
  return useApiRead((signal) => fetchTags(workspaceSlug, true, signal), `tags:${workspaceSlug}`).state
}

/** The name to show for an owner id. A Person the person cannot read has no name here. */
export function ownerName(candidates: readonly OwnerCandidate[], ownerId: string | null): string | null {
  if (ownerId === null) {
    return null
  }

  return candidates.find((candidate) => candidate.id === ownerId)?.title ?? HIDDEN_OWNER_LABEL
}

/** Whether the person may change records in this workspace. The server decides each change. */
export function canWriteIn(workspace: Workspace): boolean {
  return workspace.role === 'owner' || workspace.role === 'editor'
}
