import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'

import { recordAuditEntry } from '../audit/record.ts'
import { drizzleAuditWriter } from './auditWrites.ts'
import type { Database } from './connection.ts'
import { tag, workspace } from './schema/index.ts'
import { SEED_WORKSPACES } from './seedWorkspaces.ts'

/**
 * The starter tags every seeded workspace gets (decision 34), for
 * `make seed`, after the workspaces exist.
 *
 * A starter tag is matched by name, ignoring case. One that exists, archived
 * or not, is left exactly as it is, and records nothing. Known limit: a
 * starter tag someone renamed no longer matches, so the next seed creates it
 * again under its original name. Archive the new one, or rename it back.
 */

export const STARTER_TAGS = ['HR', 'IT', 'Software engineering', 'Finance', 'Legal', 'Clinical operations', 'Sales and marketing'] as const

export interface TagSeedOutcome {
  readonly slug: string
  /** The starter tags this run created. Empty when all were there. */
  readonly created: readonly string[]
  /** True when the workspace does not exist, so nothing was seeded in it. */
  readonly missing: boolean
}

/**
 * Creates any starter tag missing from each workspace in `slugs`. Safe to
 * repeat. Each workspace's new tags commit with their audit entries, actor
 * operator, surface cli. The workspace row is locked for share first, so a
 * workspace deleted at the same time is skipped, not half-seeded.
 */
export async function seedTags(
  db: Database,
  slugs: readonly string[] = SEED_WORKSPACES.map((seed) => seed.slug),
  names: readonly string[] = STARTER_TAGS,
): Promise<readonly TagSeedOutcome[]> {
  const outcomes: TagSeedOutcome[] = []

  for (const slug of slugs) {
    outcomes.push(await seedWorkspaceTags(db, slug, names))
  }

  return outcomes
}

async function seedWorkspaceTags(db: Database, slug: string, names: readonly string[]): Promise<TagSeedOutcome> {
  return db.transaction(async (tx): Promise<TagSeedOutcome> => {
    const [target] = await tx.select({ id: workspace.id }).from(workspace).where(eq(workspace.slug, slug)).for('share')

    if (target === undefined) {
      return { slug, created: [], missing: true }
    }

    const created: string[] = []

    for (const name of names) {
      const now = new Date()
      // Any clash is the name, ignoring case, so it is left alone. The id is new each time and cannot clash.
      const [row] = await tx
        .insert(tag)
        .values({ id: randomUUID(), workspaceId: target.id, name, createdAt: now, updatedAt: now })
        .onConflictDoNothing()
        .returning({ id: tag.id })

      if (row !== undefined) {
        await recordAuditEntry(drizzleAuditWriter(tx), {
          action: 'tag.created',
          actor: { kind: 'operator' },
          surface: 'cli',
          workspaceId: target.id,
          targetId: row.id,
          details: {},
        })
        created.push(name)
      }
    }

    return { slug, created, missing: false }
  })
}

/** One line per workspace for the person running the command. */
export function describeTagSeedOutcomes(outcomes: readonly TagSeedOutcome[]): string {
  return outcomes
    .map((outcome) => {
      if (outcome.missing) {
        return `Workspace ${outcome.slug} does not exist. No tags seeded there.`
      }

      return outcome.created.length === 0
        ? `Workspace ${outcome.slug} has every starter tag. Nothing changed.`
        : `Created ${outcome.created.length} starter tags in ${outcome.slug}: ${outcome.created.join(', ')}.`
    })
    .join('\n')
}
