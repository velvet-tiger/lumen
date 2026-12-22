---
title: "ADR-0023: Attachments stored on an S3 interface and served through Lumen"
status: accepted
date: 2026-12-05
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0004-append-only-audit-log-in-the-same-transaction.md
  - 0006-one-generic-records-table.md
  - 0011-statuses-only-editors-see.md
  - 0013-revisions-as-full-copies.md
  - ../../apps/literad/docs/plans/plan.md
---

# ADR-0023: Attachments stored on an S3 interface and served through Lumen

## Status

Accepted. The storage provider is still open, with the hosting decision (D4, VEL-511). The 25 MiB default size limit is a proposal to confirm.

## Context

Records need files: a vendor's contract, DPA and SOC 2 report, a system's diagram, an image in a handbook page (plan §5.5, VEL-530). The plan says to keep them in S3-compatible object storage, not on a host's disk, because a disk ties the app to one instance.

A file must be no more visible than its record. A viewer who cannot see a draft Page (ADR-0011) must not reach its files either. A file in a workspace the caller cannot reach must answer as if it did not exist.

Files are not text, so they do not fit the record row, its revisions (ADR-0013) or its search vector.

Local development and the tests need a store on the developer's machine. MinIO was the usual choice. MinIO stopped publishing its community Docker images in October 2025 and now ships the community edition as source only (reported by Gigazine, Chainguard and Linuxiac at the time; MinIO's GitHub issue #21647 is the place to confirm). SeaweedFS publishes images on Docker Hub (`chrislusf/seaweedfs`). Its `weed mini` command runs a single-node S3 gateway, creates buckets on start, and takes its keys from `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. Verified against 4.56: put, get, delete of a missing key, paged listing, and a wrong secret refused with `SignatureDoesNotMatch`.

## Decision

1. **Bytes live in an S3-compatible bucket, behind an `ObjectStore` interface** (`src/server/storage/`): put, get, delete and list by prefix. One implementation uses the AWS SDK v3 with the endpoint, region, bucket, keys and path style from config (`S3_*`). A memory implementation serves the tests. The provider waits on D4.
2. **Local development and the tests use SeaweedFS 4.56** in `docker-compose.yml`, beside Postgres. `make up` writes its port and development keys into `.env.local`. The tests use their own bucket, `S3_TEST_BUCKET`.
3. **Metadata lives in an `attachment` table**, workspace-owned and scoped like every other table. Each row names its record through a composite foreign key on the record id and workspace id, so a row cannot point across workspaces. A hard delete of the record takes its rows by cascade.
4. **An object's key is made of ids only**: `attachments/<workspace>/<record>/<attachment>`. The file name never reaches the key.
5. **Lumen serves every file itself.** The bucket stays private, and no presigned URL is issued. A download reads the row through the workspace scope, so the record's permissions decide, then streams the object. Anyone who can see the record lists and downloads its files. Editors and owners upload and remove them. An archived record takes no new file and loses none until it is restored.
6. **A download is safe to open in Lumen's origin.** A PNG, JPEG, GIF or WebP image is served inline with its type. Every other file, SVG included, is served as `application/octet-stream` with `Content-Disposition: attachment`, so the browser saves it and never renders it. Every answer says `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'` and `Cache-Control: private, no-store`.
7. **A file has a size limit**, `ATTACHMENT_MAX_BYTES`, 25 MiB (26,214,400 bytes) by default and at most 100 MiB. The request body is capped at the limit plus 64 KiB for the multipart framing. Over it the answer is 413 `too_large`.
8. **An upload is buffered in memory, so the route guards it before and while it reads the body.** The multipart parser holds the whole body, and the file is read into one buffer before it is stored, so one upload costs about twice its size. In order:
   1. The record is checked with the service's read-only `checkUpload`: reachable, writable by the caller, its type takes files, not archived. A caller who fails gets the refusal and never takes a slot.
   2. A declared `Content-Length` over the limit gets 413 `too_large`.
   3. The upload takes a slot. Each process runs at most 4 uploads (429 `uploads_busy` past that), and each credential (a person's sessions, an API key or an OAuth connection, as the rate limits count them) at most 2 (429 `too_many_uploads`). Both say `Retry-After: 5`.
   4. The body is read through a reader the route controls. It counts bytes, so a body with no `Content-Length` stops at the limit with 413 too. A body not read within 60 seconds is cancelled and answers 408 `upload_timeout`. Either way the slot is freed.

   The 100 MiB ceiling and the cap of 4 bound buffered uploads to under 1 GiB. Hono's body limit is not used on the upload, because it reads a body with no `Content-Length` whole before the route's checks run. The slots are per process, in memory, like the rate limits (ADR-0017).
9. **Upload and remove write audit entries in the same transaction as the row** (ADR-0004): `attachment.uploaded` and `attachment.deleted`, with the attachment id as the target and the record id, size and content type as details. The file name is left out, as a record's title is, since a person can type anything into it. The log stream carries ids only. Attachments are not part of a record's revisions.
10. **The object and the row are kept in step from the row's side.** An upload puts the object first, then commits the row and its audit entry. If that transaction refuses, the object is deleted again. If it throws, the commit may still have happened, so the object is deleted only after a read shows no row names it; if that read fails too, the object is left to the sweep. A remove commits the row's delete and its audit entry, then deletes the object. An object left behind, by a record's hard delete or by a failed delete or clean-up, is removed by the daily `attachment.orphan_sweep` job, which deletes objects no row names once they are an hour old. The hour keeps it away from an upload still committing.
11. **The record body loads only images attached to the record being shown**, at `/v1/workspaces/<slug>/records/<id>/attachments/<id>` with that record's own workspace slug and id, from Lumen's origin. Every other image stays text naming its address, as before, so another site never learns who read the record. Another record's attachment stays text too, so a body cannot make a reader's browser fetch a file from a record they did not open.
12. **A type can refuse attachments.** The type registry's `acceptsAttachments` is left out, meaning yes, on every type but Person, which sets it to false. A person's record is the place HR material would be attached, and Lumen holds no HR data. An upload there is refused `attachments_not_accepted` (409), and the record page shows no upload control.
13. **A download that loses a race with a remove answers `not_found`.** When the object is gone, the download reads the row again. No row means the file was removed in between. A row with no object is a real fault and fails loudly.
14. **Pasting or dropping an image into the body of a saved record uploads it** and inserts `![name](path)` at the cursor. A record being created has nowhere to store it yet, so the editor says to save first.
15. **MCP sees attachment metadata only.** `record_get` lists each file's id, name, type, size and upload time. No MCP tool reads or adds a file yet. One that does must carry provenance like the other MCP writes (decision 63).

## Consequences

### Positive

- One permission check decides who sees a record and its files.
- A file name can hold anything a person typed, and it never reaches a storage key, a URL path or a log line.
- Any S3-compatible provider fits, so the hosting decision is not tied to a storage vendor.
- Nothing a file holds can run as script in Lumen's origin.

### Negative

- Every download passes through the web service, which costs its bandwidth and a connection for the length of the transfer. For a handful of people and files of at most 25 MiB this is acceptable.
- Attachments are not in revisions. A revert does not bring back a removed file, and the history does not show uploads. The audit log does.
- An image is pasted only after the record is saved once.
- A removed image's markdown stays in the body and shows as a broken image until someone edits it out.
- An image pasted into an edit that is then discarded stays attached to the record. It shows in the Attachments panel, where an editor can remove it.
- Uploads are buffered, not streamed. A busy service turns a fifth upload, or a third from one caller, away for a few seconds. A connection slower than the limit over 60 seconds, about 0.4 MiB/s for a 25 MiB file, cannot upload a large file.

### Risks

- An object can outlive its row for up to a day, until the sweep. It is never served, since every download reads the row first.
- The sweep lists the whole `attachments/` prefix each run. That is fine at Lumen's size and will need paging by workspace if the bucket grows large.
- No virus scan yet (VEL-574). A file is stored as sent, and only images open in the browser.
- The S3 store is tested against SeaweedFS only. The hosted provider must pass the same contract test before go-live.

## Alternatives considered

### Presigned URLs straight from the bucket

Faster downloads, with no load on the web service. Rejected: a URL that works for anyone who holds it for its lifetime outlives a revoked role, and the bucket's own headers would decide how a browser treats the file.

### Files in Postgres

One store, with transactions covering bytes and rows. Rejected: the plan names object storage, and large binary values make backups and restores slower and dearer.

### MinIO for local development

The usual S3 emulator. Rejected: its community Docker images are no longer published, so the compose file would depend on a stale image or a local build.

### Attachments in revisions

A revision would name the files the record had at that point. Rejected for now: the file itself is not copied, so a revert could only bring back a name whose bytes are gone. The audit log already says who added and removed what.

## References

- Plan §5.5, and decisions 111 to 119 in §12
- [ADR-0004](0004-append-only-audit-log-in-the-same-transaction.md), [ADR-0011](0011-statuses-only-editors-see.md), [ADR-0013](0013-revisions-as-full-copies.md)
- `src/server/services/attachments.ts`, `src/server/routes/attachments.ts`, `src/server/storage/`, `src/server/jobs/attachmentOrphanSweep.ts`
- RFC 6266 and RFC 5987, for `Content-Disposition` with a UTF-8 file name
- SeaweedFS on Docker Hub: `chrislusf/seaweedfs`
- MinIO GitHub issue #21647, on the end of community Docker images
