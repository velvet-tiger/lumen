---
title: Architectural decision records
description: The log of decisions that shape Lumen's architecture.
status: active
updated: 2026-12-23
type: Index
---

# Architectural decision records

Write an ADR for a decision that shapes the architecture and would be costly to reverse. Copy [`template.md`](template.md), number it next in sequence, and add it below. Also record the decision in the "Decided" table of [the plan's §12](../../apps/literad/docs/plans/plan.md).

A decision about one app goes in that app's docs. ADR-0001 and ADR-0007 are Literad's, and are now in [Literad's docs](../../apps/literad/docs/adr/index.md). They keep their numbers, and no number is used twice.

| ADR | Title | Status | Date |
|---|---|---|---|
| [0001](../../apps/literad/docs/adr/0001-new-application-not-built-on-kelpie.md) | Lumen is a new application, not built on Kelpie (in Literad's docs) | Accepted | 2026-11-28 |
| [0002](0002-better-auth-provisional.md) | Better Auth as the auth library (provisional) | Proposed | 2026-11-28 |
| [0003](0003-workspaces-on-better-auth-organization-plugin.md) | Workspaces on Better Auth's organization plugin, behind Lumen's routes | Accepted | 2026-11-28 |
| [0004](0004-append-only-audit-log-in-the-same-transaction.md) | An append-only audit log, written in the same transaction as each change | Accepted | 2026-11-28 |
| [0005](0005-platform-admin-writes-outside-the-plugin-permission-model.md) | Platform admin administration, with direct writes outside the plugin's permission model | Accepted | 2026-11-28 |
| [0006](0006-one-generic-records-table.md) | One generic records table, with typed fields checked in code | Accepted | 2026-11-29 |
| [0007](../../apps/literad/docs/adr/0007-people-directory-in-company.md) | The people directory lives in Company, with names visible to every member (superseded by 0031, in Literad's docs) | Superseded | 2026-11-29 |
| [0008](0008-links-table-and-restricted-references.md) | A links table with foreign keys, and restricted references across workspaces | Accepted | 2026-11-29 |
| [0009](0009-tags-per-workspace-with-a-join-table.md) | Tags in a per-workspace table, joined to records with composite keys | Accepted | 2026-11-29 |
| [0010](0010-type-declared-list-sorts-and-columns.md) | Record types declare their list sorts and columns | Accepted | 2026-11-30 |
| [0011](0011-statuses-only-editors-see.md) | Statuses only editors see | Accepted | 2026-11-30 |
| [0012](0012-handbook-tree-in-its-own-table.md) | Handbook tree in its own table | Accepted | 2026-11-30 |
| [0013](0013-revisions-as-full-copies.md) | Revisions as full copies, in their own table | Accepted | 2026-11-30 |
| [0014](0014-workspace-api-keys-on-the-api-key-plugin.md) | Workspace API keys on Better Auth's API key plugin (ownership superseded by 0015) | Accepted | 2026-11-30 |
| [0015](0015-api-keys-belong-to-a-person.md) | API keys belong to a person | Accepted | 2026-11-30 |
| [0016](0016-stateless-mcp-endpoint-with-bearer-tokens.md) | A stateless MCP endpoint that takes bearer tokens only | Accepted | 2026-12-01 |
| [0017](0017-in-memory-rate-limits-per-credential.md) | In-memory rate limits per credential | Accepted | 2026-12-01 |
| [0018](0018-idempotency-keys-and-link-provenance.md) | Idempotency keys on create, and link provenance in its own table | Accepted | 2026-12-01 |
| [0019](0019-oauth-for-mcp-on-the-better-auth-oauth-provider.md) | OAuth 2.1 for MCP clients on Better Auth's OAuth provider | Accepted | 2026-12-01 |
| [0020](0020-lumen-as-a-starter-with-an-instance-folder.md) | Lumen as a starter, with each adopter's choices in an instance folder | Superseded by 0032 | 2026-12-02 |
| [0021](0021-removing-one-revisions-content.md) | Removing one revision's content, in place, with its audit entry in the same transaction | Accepted | 2026-12-05 |
| [0022](0022-postgres-full-text-search-behind-a-search-index.md) | Postgres full-text search behind a search index interface | Accepted | 2026-12-05 |
| [0023](0023-attachments-through-lumen-on-an-s3-interface.md) | Attachments stored on an S3 interface and served through Lumen | Accepted | 2026-12-05 |
| [0024](0024-kelpie-connections-hold-a-sealed-workspace-key.md) | Kelpie connections hold a sealed workspace key, under a key from the environment | Accepted | 2026-12-05 |
| [0025](0025-contracting-entities-as-a-managed-list.md) | Contracting entities as a managed list | Accepted | 2026-12-05 |
| [0026](0026-external-references-as-cached-snapshots-behind-providers.md) | External references as cached snapshots behind providers | Accepted | 2026-12-06 |
| [0027](0027-contacts-read-live-from-kelpie-and-never-stored.md) | Contacts read live from Kelpie and never stored | Accepted | 2026-12-06 |
| [0028](0028-kelpie-webhooks-signed-deliveries-queued-to-the-worker.md) | Kelpie webhooks: signed deliveries queued to the worker | Accepted | 2026-12-06 |
| [0029](0029-type-declared-layouts-for-the-record-page-and-form.md) | Record types declare the layout of their page and form | Accepted | 2026-12-08 |
| [0030](0030-first-platform-admin-through-a-pending-grant-on-the-invitation.md) | The first platform admin, through a pending grant on the invitation | Accepted | 2026-12-09 |
| [0031](0031-person-is-an-ordinary-workspace-scoped-type.md) | Person is an ordinary workspace-scoped type | Accepted | 2026-12-15 |
| [0032](0032-lumen-as-npm-packages.md) | Lumen as npm packages, with the instance passed in | Accepted | 2026-12-22 |
| [0033](0033-instance-extensions-as-operations.md) | An instance's REST routes and MCP tools, declared as operations | Accepted | 2026-12-22 |
| [0034](0034-instance-screens-and-record-panels.md) | An instance's own screens and record panels, passed in as components | Proposed | 2026-12-22 |

## Expected next

| Decision | Issue |
|---|---|
| D2: auth library. ADR-0002 is provisional until it is made | VEL-513 |
