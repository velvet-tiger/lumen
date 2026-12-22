import { randomUUID } from 'node:crypto'

import { recordAuditEntry } from '../audit/record.ts'
import type { SeedWorkspace } from '../instance/settings.ts'
import { drizzleAuditWriter } from './auditWrites.ts'
import type { Database } from './connection.ts'
import { workspace } from './schema/index.ts'

/**
 * The workspaces an instance starts with, for `lumen seed`. It declares
 * them in its settings (ADR-0020).
 *
 * They are written straight into the `workspace` table, matched by slug. The
 * organization plugin's create call needs an existing account to make its
 * owner, and a fresh database has none. Give someone a role afterwards with
 * `lumen member`.
 */

export interface SeedOutcome {
  readonly slug: string
  readonly kind: 'created' | 'already_present'
}

/**
 * Creates any of `seeds` that are missing. Safe to
 * repeat: a slug that exists is left exactly as it is, name included, and
 * records nothing. Each new workspace commits with its audit entry.
 */
export async function seedWorkspaces(db: Database, seeds: readonly SeedWorkspace[]): Promise<readonly SeedOutcome[]> {
  const outcomes: SeedOutcome[] = []

  for (const seed of seeds) {
    const kind = await db.transaction(async (tx): Promise<SeedOutcome['kind']> => {
      const [created] = await tx
        .insert(workspace)
        .values({ id: randomUUID(), slug: seed.slug, name: seed.name })
        .onConflictDoNothing({ target: workspace.slug })
        .returning({ id: workspace.id })

      if (created === undefined) {
        return 'already_present'
      }

      await recordAuditEntry(drizzleAuditWriter(tx), {
        action: 'workspace.created',
        actor: { kind: 'operator' },
        surface: 'cli',
        workspaceId: created.id,
        targetId: created.id,
        details: { slug: seed.slug, name: seed.name },
      })
      return 'created'
    })

    outcomes.push({ slug: seed.slug, kind })
  }

  return outcomes
}

/** One line per workspace for the person running the command. */
export function describeSeedOutcomes(outcomes: readonly SeedOutcome[]): string {
  return outcomes
    .map((outcome) => (outcome.kind === 'created' ? `Created workspace ${outcome.slug}.` : `Workspace ${outcome.slug} already exists. Nothing changed.`))
    .join('\n')
}
