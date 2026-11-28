import { randomUUID } from 'node:crypto'

import type { Database } from './connection.ts'
import { workspace } from './schema/index.ts'

/**
 * The three workspaces Lumen starts with (plan §3, decision 2), for
 * `make seed`.
 *
 * They are written straight into the `workspace` table, matched by slug. The
 * organization plugin's create call needs an existing account to make its
 * owner, and a fresh database has none. Give someone a role afterwards with
 * `make member`.
 */

export const SEED_WORKSPACES = [
  { slug: 'company', name: 'Company' },
  { slug: 'nextrad', name: 'Nextrad' },
  { slug: 'literad', name: 'Literad' },
] as const

export interface SeedOutcome {
  readonly slug: string
  readonly kind: 'created' | 'already_present'
}

/**
 * Creates any of the three that are missing. Safe to repeat: a slug that
 * exists is left exactly as it is, name included.
 */
export async function seedWorkspaces(db: Database): Promise<readonly SeedOutcome[]> {
  const outcomes: SeedOutcome[] = []

  for (const seed of SEED_WORKSPACES) {
    const inserted = await db
      .insert(workspace)
      .values({ id: randomUUID(), slug: seed.slug, name: seed.name })
      .onConflictDoNothing({ target: workspace.slug })
      .returning({ id: workspace.id })

    outcomes.push({ slug: seed.slug, kind: inserted.length === 0 ? 'already_present' : 'created' })
  }

  return outcomes
}

/** One line per workspace for the person running the command. */
export function describeSeedOutcomes(outcomes: readonly SeedOutcome[]): string {
  return outcomes
    .map((outcome) => (outcome.kind === 'created' ? `Created workspace ${outcome.slug}.` : `Workspace ${outcome.slug} already exists. Nothing changed.`))
    .join('\n')
}
