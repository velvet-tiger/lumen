import { randomUUID } from 'node:crypto'

import type { Caller } from '../actor.ts'
import { revisionActorOf } from '../actor.ts'
import type { NewLinkChangeRow } from '../db/linkChangeWrites.ts'
import type { LinkChangeSubject } from '../db/linkReads.ts'
import type { Provenance } from '../records/provenance.ts'

/**
 * The `record_link_change` row for a link made or removed (ADR-0018): who,
 * where from, why and from what. Never the link's note. The link service
 * writes one for each link it makes or removes; a hard delete writes one for
 * each link to the record from another record, which its cascade removes.
 */
export function linkChangeRow(caller: Caller, action: 'created' | 'deleted', link: LinkChangeSubject, provenance: Provenance, at: Date): NewLinkChangeRow {
  return {
    id: randomUUID(),
    linkId: link.id,
    recordId: link.sourceId,
    workspaceId: link.workspaceId,
    targetId: link.targetId,
    kind: link.kind,
    action,
    ...revisionActorOf(caller.actor),
    surface: caller.surface,
    summary: provenance.summary ?? null,
    sources: [...(provenance.sources ?? [])],
    createdAt: at,
  }
}
