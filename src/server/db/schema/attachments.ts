import { sql } from 'drizzle-orm'
import { bigint, check, foreignKey, index, pgTable, text, timestamp, unique } from 'drizzle-orm/pg-core'

import { AUDIT_ACTOR_KINDS, AUDIT_SURFACES } from './audit.ts'
import { record } from './records.ts'

/**
 * Attachments (VEL-530, ADR-0023): files on a record, such as a contract PDF
 * or an image pasted into the body. The bytes live in S3-compatible object
 * storage under `storage_key`. This row says what the file is, whose record
 * it is on, and who put it there.
 *
 * The record key is the pair (record_id, workspace_id), like `record_tag`, so
 * an attachment is always in its record's workspace. A hard delete of the
 * record takes its rows with it. The objects stay in storage until the orphan
 * sweep finds no row names them (`jobs/attachmentOrphanSweep.ts`).
 *
 * `storage_key` is built from the workspace, record and attachment ids, never
 * the file name, so nothing a person typed reaches the storage layer's paths.
 *
 * The uploader columns follow `record_revision` and `record_link_change`:
 * the actor kind, the account it acts for, and the API key or OAuth
 * connection it came through.
 */

/** The longest file name, after trimming. */
export const ATTACHMENT_FILE_NAME_MAX_CHARACTERS = 255

/** The longest content type, such as `application/vnd.openxmlformats-officedocument.wordprocessingml.document`. */
export const ATTACHMENT_CONTENT_TYPE_MAX_CHARACTERS = 255

/** Who uploaded: the audit log's kinds, less `anonymous`, which never writes. */
export const ATTACHMENT_ACTOR_KINDS = AUDIT_ACTOR_KINDS.filter((kind) => kind !== 'anonymous')

const oneOf = (column: string, values: readonly string[]) => sql.raw(`${column} in (${values.map((value) => `'${value}'`).join(', ')})`)

export const attachment = pgTable(
  'attachment',
  {
    id: text().primaryKey(),
    // The record's workspace: the key below includes it.
    workspaceId: text().notNull(),
    recordId: text().notNull(),
    fileName: text().notNull(),
    contentType: text().notNull(),
    sizeBytes: bigint({ mode: 'number' }).notNull(),
    // Lowercase hex.
    sha256: text().notNull(),
    storageKey: text().notNull(),
    actorKind: text().notNull(),
    actorAccountId: text(),
    // An API key or OAuth connection id.
    actorCredentialId: text(),
    surface: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: 'attachment_record_fk',
      columns: [table.recordId, table.workspaceId],
      foreignColumns: [record.id, record.workspaceId],
    }).onDelete('cascade'),
    unique('attachment_storage_key_unique').on(table.storageKey),
    // A record's list, oldest first.
    index('attachment_record_idx').on(table.recordId, table.workspaceId, table.createdAt),
    check('attachment_file_name_check', sql.raw(`length(file_name) between 1 and ${ATTACHMENT_FILE_NAME_MAX_CHARACTERS}`)),
    check('attachment_content_type_check', sql.raw(`length(content_type) between 1 and ${ATTACHMENT_CONTENT_TYPE_MAX_CHARACTERS}`)),
    check('attachment_size_bytes_check', sql`size_bytes >= 0`),
    check('attachment_sha256_check', sql`sha256 ~ '^[0-9a-f]{64}$'`),
    check('attachment_actor_kind_check', oneOf('actor_kind', ATTACHMENT_ACTOR_KINDS)),
    check('attachment_surface_check', oneOf('surface', AUDIT_SURFACES)),
  ],
)
