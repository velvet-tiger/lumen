import { foreignKey, pgTable, text } from 'drizzle-orm/pg-core'
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api'
import { describe, expect, it } from 'vitest'

import { record, user, workspace } from './schema.ts'

/** A table as an instance would write it in its `db/schema.ts`. */
const acmeVisit = pgTable(
  'acme_visit',
  {
    id: text().primaryKey(),
    workspaceId: text()
      .notNull()
      .references(() => workspace.id),
    recordId: text().notNull(),
    visitedBy: text().references(() => user.id),
  },
  (table) => [foreignKey({ columns: [table.recordId, table.workspaceId], foreignColumns: [record.id, record.workspaceId] })],
)

describe('the public schema entry', () => {
  it('lets drizzle-kit generate an instance table that references core, and creates no core table', async () => {
    const before = generateDrizzleJson({}, undefined, undefined, 'snake_case')
    const statements = await generateMigration(before, generateDrizzleJson({ acmeVisit }, before.id, undefined, 'snake_case'))
    const script = statements.join('\n')

    expect(script.match(/CREATE TABLE "[a-z_]+"/gu)).toEqual(['CREATE TABLE "acme_visit"'])
    expect(script).toContain('REFERENCES "public"."workspace"("id")')
    expect(script).toContain('REFERENCES "public"."record"("id","workspace_id")')
    expect(script).toContain('REFERENCES "public"."user"("id")')
  })
})
