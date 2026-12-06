---
title: "ADR-0028: Kelpie webhooks: signed deliveries queued to the worker"
status: accepted
date: 2026-12-06
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0004-append-only-audit-log-in-the-same-transaction.md
  - 0024-kelpie-connections-hold-a-sealed-workspace-key.md
  - 0026-external-references-as-cached-snapshots-behind-providers.md
  - ../architecture/kelpie-api.md
---

# ADR-0028: Kelpie webhooks: signed deliveries queued to the worker

## Status

Accepted. Built and tested against a fake Kelpie (VEL-562). The live check waits on staging (VEL-517).

## Context

A Kelpie reference keeps a cached snapshot (ADR-0026). Until now it changed only when a person pressed Refresh. Kelpie sends webhooks when a record is created, updated or deleted. The body carries the record's type and id only, so Lumen must read the item again to refresh it.

Kelpie's rules for a receiver are in [kelpie-api.md §8](../architecture/kelpie-api.md#8-webhooks). In short: verify an HMAC-SHA256 signature over the raw body, refuse a delivery outside a time window, dedupe on the body's id, and answer within 10 seconds. Delivery is at least once.

A delivery has no Lumen caller. There is no session, key or token. Every other write path in Lumen starts from a caller and a scope.

The owner decided on 2026-12-06 that Lumen registers the webhook itself, rather than a person in Kelpie's admin page.

## Decision

1. **Lumen registers one webhook per connected workspace.** When a check finds the key working and no webhook is registered, Lumen lists the Kelpie workspace's webhooks, deletes any at its own address, and registers one for `record.created`, `record.updated` and `record.deleted`. The address is `<public origin>/v1/kelpie/webhooks/<workspace id>`. The secret Kelpie gives once is sealed with AES-256-GCM under `SECRET_ENCRYPTION_KEY`, bound to the workspace (`kelpie-webhook:<workspace id>`), as the key is in ADR-0024. This is the second secret an ADR names for sealed storage.
2. **The key needs `webhooks:write`.** Without it, or when Kelpie refuses the registration, the connection still works for reads. The webhook shows as failing with the reason, and the owner's next Test tries again.
3. **A changed key or address retires the webhook.** The old webhook is deleted in Kelpie with the old key, best effort, after the change commits. Disconnecting does the same. Each removal writes `kelpie_connection.webhook_removed` in the same transaction as the change. A registration writes `kelpie_connection.webhook_registered`. The entries carry the Kelpie webhook id and a reason, never the secret.
4. **The route is `POST /v1/kelpie/webhooks/:workspaceId`, with the signature as the only credential.** It reads the raw body, at most 64 KiB, and then:
   - 404 when the workspace has no registered webhook;
   - 401 when no signature value matches;
   - 400 when the body is not a delivery, is more than 5 minutes old or 1 minute ahead, or names another Kelpie workspace than the connection reaches;
   - 202 otherwise, a repeat included.
5. **An accepted delivery queues one job in the same transaction as its row.** `kelpie_webhook_delivery` holds one row per workspace and delivery id. The web service sends the `kelpie.webhook_refresh` job through pg-boss's `fromDrizzle` adapter on the same transaction, so a row never exists without its job, nor a job without its row. A repeat finds the row and queues nothing. The web service starts pg-boss with maintenance off; the worker keeps it.
6. **The job refreshes every reference to the item through a system path.** `refreshItem` takes a workspace, provider, object type, external id and source, with no caller. It reads Kelpie once and applies the snapshot to every matching reference in that workspace. A reference with another source is left alone. An item Kelpie no longer has is marked gone, as a manual refresh does. It writes no revision and no audit entry, as a refresh never does. When Kelpie cannot answer, the job throws and pg-boss retries it 4 times with backoff. A workspace that has disconnected drops the job.
7. **The delivery rows are purged hourly.** `kelpie.webhook_delivery_purge` deletes rows older than an hour. Kelpie stops retrying after about 4 minutes, and Lumen refuses a delivery more than 5 minutes old.

## Consequences

### Positive

- A change in Kelpie reaches Lumen's snapshots within seconds, with no person pressing Refresh.
- Kelpie gets its answer at once. The slow read from Kelpie happens in the worker.
- A repeated delivery, a crash between the row and the job, or a retried job leaves the same end state.
- The secret never passes through a person's hands or a log.

### Negative

- The web service now holds a pg-boss connection.
- The webhook route and the refresh job read and write without a caller. The scope module names this path as an exception.
- Owners must add `webhooks:write` to existing keys and press Test once (release note in kelpie-api.md §2).

### Risks

- Two registrations at the same time could leave a row marked registered whose webhook the other registration deleted. Deliveries would then fail the signature check until the next Test. Lumen is internal and an owner presses Test rarely, so this is noted and left.
- The route has no rate limit (out of scope for VEL-562). A caller without the secret gets a 401 or 404 after one indexed read and one HMAC. A follow-up can add a limit per workspace.
- Secret rotation is not built. A rotated secret in Kelpie would fail every delivery until the next Test re-registers.
- A delivery lost by Kelpie, or a restore Kelpie does not signal, is caught only by the nightly reconcile (VEL-563).

## Alternatives considered

### Refresh inside the request

Simpler, but a slow or rate-limited Kelpie would push the answer past Kelpie's 10 seconds. Kelpie would then retry and add load.

### A person registers the webhook in Kelpie

The secret would be copied by hand into Lumen. Rejected by the owner.

### Dedupe on the `Kelpie-Delivery` header

The signature does not cover it. Kelpie's guide says to dedupe on the body's id.

## References

- [kelpie-api.md §8 Webhooks](../architecture/kelpie-api.md#8-webhooks)
- ADR-0024 for the sealed key, ADR-0026 for references and refresh
- VEL-562, VEL-563, VEL-517
