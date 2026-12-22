---
title: Kelpie Cloud API for Lumen
description: What Kelpie Cloud's REST API, webhooks and keys give Lumen's Kelpie integration, what was tested live, and what is missing.
status: active
updated: 2026-12-05
type: Reference
related:
  - ../../apps/literad/docs/plans/plan.md
---

# Kelpie Cloud API for Lumen

This page is the reference for the Kelpie integration (plan §8, L3). It answers the VEL-555 spike: what Kelpie Cloud gives Lumen, and what it does not.

Each statement carries one of these marks:

| Mark | Meaning |
|---|---|
| **Verified** | Seen live against Kelpie Cloud on 2026-12-05 |
| **Source** | Read in Kelpie's code (`~/working/velvet-tiger/kelpie/kelpie-crm/packages`), not seen live |
| **Documented** | Read in Kelpie's docs only. Documented, not verified |

The live test used a workspace key with only the `read:all` scope, on a Kelpie Cloud workspace that holds no records yet. So every list came back empty. Response shapes for records come from Kelpie's source. Only `GET` calls and read-only MCP tools were used.

Kelpie's own references: [`kelpie-crm/docs/api-reference.md`](../../../../../../velvet-tiger/kelpie/kelpie-crm/docs/api-reference.md) and [`kelpie-crm/docs/agents/api-and-webhooks.md`](../../../../../../velvet-tiger/kelpie/kelpie-crm/docs/agents/api-and-webhooks.md). Those paths exist on the maintainer's machine only.

## 1. Host and authentication

| Item | Value | Mark |
|---|---|---|
| Base URL | `https://au.kelpiecrm.com` | Verified |
| REST | `/v1/...` | Verified |
| MCP | `POST /mcp`, Streamable HTTP | Verified |
| Credential | `Authorization: Bearer kp_live_…` (workspace key) | Verified |
| No credential | `401 unauthorized` on `/v1/people`, `/v1/search` and `/v1/webhooks` | Verified |

`GET /v1/public/config` answers `{"runtime_mode":"production","site_name":"Kelpie Cloud","signups_enabled":false,"regions":[]}` with no credential (verified).

Kelpie's billing and pricing docs name the regional hosts `<region>.kelpiecloud.com`. `au.kelpiecloud.com` does not resolve (verified). Use `au.kelpiecrm.com`. The Kelpie docs are wrong on this point.

Responses come through Fly.io. The `fly-request-id` on the live calls ended in `-sin`, which is Fly's Singapore edge (verified). Where the app itself runs was not checked from the outside. Kelpie's docs say Sydney.

## 2. Keys and scopes

A workspace key belongs to the workspace, not to a person. It acts with the **admin** role (Source: `WORKSPACE_KEY_ROLE` in `server/src/modules/auth/credentials.ts`). Its scopes then limit which routes it reaches. A key is bound to one workspace. There is no workspace parameter on record routes (Documented, consistent with the live calls).

Scopes have three verbs. Write implies read. Delete is separate and implies neither (Source: `schemas/src/apiKeyScopes.ts`).

| Scope or preset | What it gives Lumen | Mark |
|---|---|---|
| `read:objects` | Read every record type, search, tags and activities. **Not** members, webhooks or pipeline stages | Source |
| `read:all` | Every `:read` scope, members and webhooks included. Cannot register a webhook | Source. The live key had it, and members and webhooks both answered 200 (Verified) |
| `members:read` | `GET /v1/workspaces/:id/members` and the invites list | Source, Verified with `read:all` |
| `pipeline_stages:read` | `GET /v1/pipeline_stages` and `GET /v1/pipeline_stages/:id`, the stage labels Lumen shows on a reference (VEL-560). Pipeline stages are object configuration, so `read:objects` does not give it. `read:all` does, and so do `admin:objects` and `admin`, because write implies read | Source: the route rule in `packages/server/src/lib/apiKeyScopes.ts` and `API_KEY_OBJECT_CONFIG_RESOURCES` in `packages/schemas/src/apiKeyScopes.ts` |
| `webhooks:write` | Create, update, delete and rotate webhooks. Implies `webhooks:read` | Source |
| `write:objects` | The default for a new key with no scopes chosen. Lumen does not need it | Documented |

**The key Lumen needs** is `read:objects`, `members:read`, `pipeline_stages:read` and `webhooks:write`. That reads records, lists members to match Persons, reads the stage of a deal, opportunity or partnership (VEL-560), and registers the webhook. A key without `pipeline_stages:read` fails the connection check with `missing_scope`.

**Release note for VEL-560.** After deploy, each connected workspace's owner extends the Kelpie key with `pipeline_stages:read` and presses Test again. A connection checked before VEL-560 keeps its stored working state, so until then every deal, opportunity or partnership add and refresh fails `missing_scope`. A key with only `read:all` cannot register the webhook. Lumen registers it itself and needs `webhooks:write` (see the VEL-562 release note below).

**Release note for VEL-562.** After deploy, each connected workspace's owner extends the Kelpie key with `webhooks:write` and presses Test again. Lumen then registers its webhook. Until then the Kelpie panel shows "Updates from Kelpie" off with `missing_scope`, and references change only on Refresh. Reads keep working. The worker also needs `SECRET_ENCRYPTION_KEY` from this release.

A key cannot call `/v1/auth/me`. It answers `403 forbidden`, "This endpoint needs a signed-in user" (Verified). To learn its workspace, a key calls the MCP tool `workspace_get` (Verified), or Lumen stores the workspace id when the connection is set up. `GET /v1/workspaces/:id` then answers `{ id, name, timezone }` (Verified).

`GET /v1/api-keys?kind=workspace` lists the workspace's keys with their scopes (Verified). The `kind` parameter is required (`422` without it, verified).

## 3. Wire conventions

- Bodies are `snake_case` JSON. Times are ISO 8601 UTC (Documented, Verified on `joined_at`).
- Ids are a type prefix plus a ULID: `per_`, `com_`, `ws_`, `mem_`, `usr_` (Verified for `ws_`, `mem_`, `usr_`, `key_`).
- Lists answer `{ "data": [...], "next_cursor": string | null }` (Verified). `?limit=` is 1 to 200; 500 answers `422` "Use a whole number from 1 to 200" (Verified).
- Errors answer `{ "error": { "code", "message", "details?" } }` (Verified for `401`, `403`, `404` and `422`).
- An unknown id answers `404 not_found`, for example "Person not found" (Verified for people and companies).
- `POST` takes an `Idempotency-Key` header, kept 24 hours per caller (Documented). Lumen only reads, so this matters only for webhook registration.

## 4. Rate limits

600 requests per 60 seconds per key. Over that, `429` with `Retry-After` (Documented).

Successful answers carry no rate-limit headers (Verified). Lumen cannot see how close it is to the limit. It must handle `429` and `Retry-After` when they come. The limit was not pushed in the test.

Kelpie's pricing doc lists per-plan rate limits as reserved, not built (Documented).

## 5. Plan access

Kelpie's pricing doc says the API, MCP, webhooks and agent tasks are on every plan, Free included (Documented: `kelpie/docs/plans/features/pricing.md`). On the live workspace, the API, MCP, members and webhooks list all answered 200 (Verified). The record limit counts People plus Companies: 1,000 on Free (Documented). Lumen only reads, so the limit does not affect it.

## 6. Endpoints Lumen will use

Every route below answered 200 live with the `read:all` key (Verified), except where marked. Fields are from the wire mappers in Kelpie's source.

| Use in Lumen | Route | Filters | Fields for the snapshot |
|---|---|---|---|
| Vendor's Company | `GET /v1/companies/:id`, `GET /v1/companies` | `q`, `person_id` | `id`, `name`, `domain`, `industry`, `description`, `stage`, `summary`, `is_own`, `updated_at` |
| Vendor's contacts | `GET /v1/people?company_id=<com_id>` | `q`, `company_id` (repeats) | `id`, `name`, `email`, `phones`, `summary`, `updated_at` |
| Contact titles | `GET /v1/positions?company_id=<com_id>` | `person_id`, `company_id` | `id`, `person_id`, `company_id`, `title` |
| Project's Deals | `GET /v1/deals/:id`, `GET /v1/deals` | `q`, `company_id`, `stage_id`, `person_id` | `id`, `name`, `company_id`, `stage_id`, `owner_id`, `summary`, `updated_at` |
| Project's Opportunities | `GET /v1/opportunities/:id`, `GET /v1/opportunities` | `q`, `kind`, `company_id`, `stage_id` | `id`, `name`, `kind`, `company_id`, `stage_id`, `owner_id`, `summary`, `updated_at` |
| Project's Partnerships | `GET /v1/partnerships/:id`, `GET /v1/partnerships` | `q`, `kind`, `company_id`, `stage_id`, `person_id` | `id`, `name`, `kind`, `company_id`, `stage_id`, `owner_id`, `summary`, `updated_at` |
| Stage names (VEL-560) | `GET /v1/pipeline_stages/:id`, `GET /v1/pipeline_stages` | `kind` | `id`, `kind`, `slug`, `label`, `open`, `sort_order`, `created_at`, `updated_at` (Source: `pipelines/routes.ts`). Lumen keeps the label only. Needs `pipeline_stages:read`. Not tested live |
| Picker (VEL-558) | `GET /v1/search?q=&type=company&limit=10` | `q` (1 to 200 characters), `type` (repeats; Lumen sends one per call), `limit` (1 to 200) | `id`, `title`, `subtitle`, `snippet` of the group asked for. Lumen sends 2 to 200 trimmed characters, asks for 10, and makes at most 120 searches a minute per Lumen workspace (ADR-0026 "Search") |
| Persons to Kelpie users | `GET /v1/workspaces/:ws_id/members` | none | `id`, `user_id`, `name`, `email`, `role`, `joined_at` |

The vendor's contacts take two calls. `GET /v1/people?company_id=` returns the people. `GET /v1/positions?company_id=` returns their titles at that company. People search with `q` matches name, first and last name, email, summary and addresses (Source: `people/repository.ts`).

**Contacts in Lumen (VEL-559).** Lumen reads each list with `limit=200` and one page, and reads `data` and `next_cursor` from each answer. On 2026-12-06, a dummy workspace with one company, one person and one position answered 200 for both lists (Verified). People carry `id`, `name` and `email`. Positions carry `id`, `person_id`, `company_id` and `title` (Verified). Lumen's client read them into one contact with one title (Verified). An unknown `company_id` answers 200 with an empty list, not 404 (Verified). The person link `<origin>/people/:id` is still assumed, from Kelpie's web routes. A workspace with more than one page of people or positions has not been read live. Lumen holds a successful read for 60 seconds in memory and stores nothing (ADR-0027).

**Search** answers this shape (Verified):

```json
{
  "query": "acme",
  "limit": 10,
  "total": 0,
  "groups": [
    { "type": "person", "total": 0, "items": [] },
    { "type": "company", "total": 0, "items": [] }
  ]
}
```

Each item has `id`, `title`, `subtitle`, `snippet`, `target_type` and `target_id` (Source). Search covers fifteen collections. Positions are not one of them. Every word matches as a prefix (Documented in the MCP tool's description).

**Owners.** `owner_id` on a Deal, Opportunity or Partnership is a Kelpie **member id** (`mem_…`), not a user id (Documented: bulk actions take "a member id"). Mapping it to a Person through the members list is future work. It waits on a Kelpie `owner_id` filter (decision 163).

**Links to Kelpie's UI.** No record carries a URL. Kelpie's web app links a company as `/companies/<id>` (Source: the UI package). Lumen can build `https://au.kelpiecrm.com/companies/<id>` for the snapshot's URL. The same pattern for people, deals, opportunities and partnerships is an assumption to confirm in VEL-557.

**Custom fields.** The six main record types carry a `custom_fields` object with workspace-defined keys (Documented). `GET /v1/custom_fields?object_type=company` lists them; it answered an empty list live (Verified).

## 7. Matching Lumen Persons to Kelpie users

`GET /v1/workspaces/:ws_id/members` lists every member with their `email` (Verified, over REST and over MCP `workspace_members_list`). It returns the whole list in one page. `next_cursor` was `null` (Verified).

There is **no email filter**. Lumen fetches the list and matches emails itself, ignoring case. The list is small (one member live), so this is cheap.

The route needs `members:read`. `read:objects` does not include it (Source). An unknown workspace id answers `404 Workspace not found` (Verified).

A Kelpie member's email is their Kelpie sign-in address. It may not be the same as their Google Workspace address in Lumen. VEL-561 must handle a Person with no matching member.

**Matching in Lumen (VEL-561).** Lumen reads the list for each connected workspace. It matches a Person's work email to a member's email, after trimming and lower-casing both. The Person page shows a match for any Person, including one who has left. The owner's unmatched list covers current Persons only: active and not archived. Matching uses the address as Kelpie sent it. An address with an invisible or control character counts as no address. Only the copy shown is cleaned. The match is worked out on each read and never stored. A successful read is held for 60 seconds in memory, and a failed read for 15 seconds. Reads that start together share one call. An email two or more members share matches none of them, and the owner's list shows it. A Person whose Kelpie address differs from their work email shows as unmatched; there is no override field (decision 162). Lumen reads one page. An answer with a `next_cursor` fails as `too_many_members`, so no member is dropped silently. Only one page has been seen live.

**What a member owns.** Kelpie has no `owner_id` filter on the deals, opportunities or partnerships lists, and its web app has no page for one member's items (Source). So Lumen does not link a Person to what they own in Kelpie yet (decision 163).

## 8. Webhooks

| Item | Value | Mark |
|---|---|---|
| Register | `POST /v1/webhooks` with `{ "url", "events" }`. The body is strict: an unknown field is `422`. At least one event, none repeated | Source |
| Who can register | A workspace key with `webhooks:write` (workspace keys act as admin) | Source |
| List | `GET /v1/webhooks` answered `{ "data": [], "next_cursor": null }` | Verified |
| Events | `record.created`, `record.updated`, `record.deleted`, `form.submitted`. Any other event is refused | Documented, Source (`webhooks/payloads.ts`) |
| Per workspace | 20 webhooks. One more answers `409` | Documented |
| Secret | Returned once on registration. Rotate with `POST /v1/webhooks/:id/rotate_secret`, at once or with 24 hours of overlap | Documented |

A delivery is a `POST` with this body (Documented):

```json
{
  "id": "whd_01J8ZQ3R9V6X",
  "event": "record.updated",
  "created_at": "2026-08-24T01:00:00.000Z",
  "workspace_id": "ws_01J8ZQ3R9V6X",
  "data": { "object_type": "company", "record_id": "com_01J8ZQ3R9V6X" }
}
```

The body carries **only the type and the id**. Lumen must fetch the record again to refresh a snapshot. On `record.deleted` the fetch answers `404`, which confirms the deletion.

**Signing.** `Kelpie-Signature: sha256=<hex>` is an HMAC-SHA256 of the raw body under the secret. During a rotation it holds two comma-separated values. Accept if any value matches, compared in constant time (Documented).

**Receiving.** Kelpie's integrator guide sets the order, and Lumen should follow it:

1. Read the raw body.
2. Verify the signature. Answer `401` if no value matches.
3. Parse the body.
4. Refuse a `created_at` more than 5 minutes old or more than 1 minute in the future.
5. Dedupe on the body's `id`. Do not dedupe on the `Kelpie-Delivery` header, which the signature does not cover.

**Delivery.** At least once. A non-2xx answer or a redirect is a failure. Three retries over about 4 minutes, each with the same `id` and a new `created_at` and signature. The answer must come within 10 seconds (Documented). Kelpie calls webhooks "a fast signal, not a ledger" and advises reconciling by polling. That fits the nightly reconcile in VEL-563.

No webhook was registered in this spike. Signing and delivery were not tested live.

**Lumen's receiver (VEL-562).** Built as above, against a fake Kelpie that follows Kelpie's source: list, register and delete, and deliveries signed with the fake's secret. The route answers 404, 401, 400 or 202, and queues the refresh in the worker (ADR-0028). Not yet tested live (VEL-517).

## 9. MCP

`POST /mcp` speaks the `2026-07-28` revision and the two before it (Documented). With `2026-07-28`, a `tools/call` request needs these headers and fields, or it answers `400` (Verified):

- `MCP-Protocol-Version: 2026-07-28`
- `Mcp-Method: tools/call` and `Mcp-Name: <tool>`
- `params._meta["io.modelcontextprotocol/protocolVersion"]: "2026-07-28"`

`GET /v1/mcp/tools` listed 147 tools for the `read:all` key (Verified). They include `workspace_get`, `workspace_members_list`, `search_query` and the list and get tools for each record type.

Lumen does not call Kelpie's MCP. An agent connected to both servers follows a Kelpie reference with Kelpie's own tools (plan §8). This section is here for that agent's setup.

OAuth discovery for Kelpie's MCP is live at `/.well-known/oauth-protected-resource/mcp`. It names `read:objects` and `write:objects` as the scopes (Verified).

## 10. What is missing

| Gap | Effect on Lumen | Issue |
|---|---|---|
| No email filter on members | Fetch the whole list and match in Lumen | VEL-561 |
| No `owner_id` filter on deals, opportunities or partnerships, and no Kelpie page for a member's items | Lumen cannot link a Person to what they own in Kelpie. Waits on Kelpie (decision 163) | VEL-561 |
| Webhook bodies carry ids only | Each event costs one `GET` to refresh the snapshot | VEL-562 |
| No webhook event for member changes | A Kelpie member who joins, leaves or changes email is seen only by the nightly reconcile | VEL-563 |
| No restore event | A record deleted in Kelpie and restored there is not signalled. Kelpie's docs list no restore | VEL-562 |
| No batch get by id on people or companies | Refreshing many snapshots costs one call each, or a filtered list where one exists (`company_id`) | VEL-563 |
| No rate-limit headers on success | Lumen sees the limit only when a `429` arrives | VEL-556 |
| No URL on records | Lumen builds UI links from a path pattern it does not control | VEL-557 |
| Positions are not searchable | The picker cannot find a contact by job title | VEL-558 |
| Regional hosts in Kelpie's docs do not resolve | Configure `au.kelpiecrm.com` explicitly | Kelpie docs |

## 11. Open questions

1. Which Kelpie Cloud workspace each Lumen workspace connects to. This is Q11, VEL-554. The live key belongs to a Kelpie workspace named NextRad.
2. ~~Whether Lumen registers the webhook itself, which needs `webhooks:write`, or a person registers it by hand in Kelpie.~~ Answered by the owner on 2026-12-06: Lumen registers it, so the secret goes straight into Lumen's encrypted store and is never copied by hand (VEL-562, ADR-0028).
3. ~~Whether the record UI paths for people, deals, opportunities and partnerships follow the `/companies/<id>` pattern.~~ Answered in VEL-557, read in Kelpie's source, not seen live: Kelpie's web app routes `people/:id`, `companies/:id`, `deals/:id`, `opportunities/:id` and `partnerships/:id` at the root, inside its shell (`kelpie-crm/packages/ui/src/app/KelpieApp.tsx`). Lumen builds a reference's link as `<connection origin>/<collection>/<id>` (ADR-0026). The record reads are `GET /v1/<collection>/:id`, which answer the object itself, not wrapped in `data`.

## 12. Live check of Lumen's connection (VEL-556)

Run on 2026-12-05 against `https://au.kelpiecrm.com`, with a workspace key the owner approved for this check. The calls only read. The key was not written to any file.

| Call | Status | Content-Type | Answer |
|---|---|---|---|
| `POST /mcp`, `tools/call` with `workspace_get` | 200 | `application/json` | Text with the workspace id and name |
| `GET /v1/workspaces/:id/members` | 200 | `application/json` | `data` with one member |
| `GET /v1/companies?limit=1` | 200 | `application/json` | `data` empty |

- The MCP answer is plain JSON, not `text/event-stream`. The connection client reads JSON only, so the check works with this answer. (Verified)
- `createKelpieClient` in `packages/server/src/kelpie/kelpieClient.ts` returned `working` for this key, and named the Kelpie workspace NextRad. (Verified)
- The check made six requests with one key, well under the 600 per minute limit. (Verified)

Not run live: a refused key (401), a key without the scope (403), an unknown workspace (404) and a rate limit (429). The client maps each status to a failure message, and its tests cover the mapping. The Kelpie status codes for those cases come from Kelpie's documented error shape (Documented, not checked live).
