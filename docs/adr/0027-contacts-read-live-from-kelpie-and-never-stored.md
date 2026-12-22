---
title: "ADR-0027: Contacts read live from Kelpie and never stored"
status: accepted
date: 2026-12-06
type: ADR
supersedes: ~
superseded-by: ~
related:
  - ../../apps/literad/docs/adr/0007-people-directory-in-company.md
  - 0024-kelpie-connections-hold-a-sealed-workspace-key.md
  - 0026-external-references-as-cached-snapshots-behind-providers.md
  - ../architecture/kelpie-api.md
  - ../../apps/literad/docs/plans/plan.md
---

# ADR-0027: Contacts read live from Kelpie and never stored

## Status

Accepted, 2026-12-06. The owner approved the plan for VEL-559 on 2026-12-06. Plan §12 records its decisions as 146 to 152. This ADR amends ADR-0026 for contacts only. A live check on 2026-12-06, against a dummy Kelpie workspace, confirmed the people and positions lists, their item fields and the answer for an unknown company (Kelpie API notes, section 6).

## Context

A Vendor holds one Kelpie company (ADR-0026). VEL-559 adds the people at that company, with the titles they hold there. A person opens the Vendor and sees who to call.

Three rules bind this work:

- Kelpie owns external people and companies. Lumen links to them and keeps only a small snapshot. It never copies them (AGENTS.md).
- Lumen keeps no personal data it does not need. A contact is not a Lumen Person. Persons are internal staff (ADR-0007).
- ADR-0026 says lists and record pages never call a provider. A contact list is not a snapshot, so that rule needs a narrow exception.

If Kelpie is down, the Vendor page must still load. It must say that contacts cannot be shown right now.

## Decision

1. **A provider may list contacts.** A provider declares `contacts` on each object type that has them. The provider registry refuses a provider whose declaration and contacts reader do not agree.
2. **Only company references have contacts.** A deal, opportunity or partnership answers `contacts_not_supported` (422).
3. **A contacts read is live.** It calls Kelpie's people list and positions list, each filtered by `company_id` and read for one page of 200. Titles join to people by person id. The answer says `truncated` when either list has more than one page.
4. **Nothing is stored.** There is no table, no snapshot field, no revision and no audit entry for a contact. A successful read is held in process memory for 60 seconds, keyed by workspace, Kelpie source and company id. A failed read is not held. A restart empties the cache.
5. **Access checks run before the cache.** A read checks the workspace connection and the reference's source first. A removed connection, or one that now reaches another Kelpie workspace, ends contacts at once, even within the minute.
6. **The list is read on request.** The record page does not load contacts. A person opens the list, and the read runs then. Any role that reads the record may read its contacts.
7. **A Vendor holds one Kelpie company.** A declared reference may set `limit`. The Vendor's Kelpie company declares a limit of 1. The service refuses a second reference of that kind (409 `too_many_of_kind`). It checks before the fetch and again under the record lock.
8. **A failed read says so.** The panel shows "Contacts can’t be shown right now." with Kelpie's own message when it gave one. The record and its other references still load.

Logs for a contacts read carry ids, result codes and counts. They never carry names, emails or titles.

## Consequences

### Positive

- No contact data sits at rest in Lumen. A Kelpie change shows at the next read, after at most one minute of cache.
- The one-company rule holds in the database write, not only in the form.
- A Kelpie outage affects only the contacts list. Record pages load as before.

### Negative

- Opening the list calls Kelpie twice, once for people and once for positions. The 60-second cache limits repeat opens of one item.
- Contacts depend on Kelpie being up. Nothing is shown while it is down.
- The cache is per process. Each API process holds its own copy, so one item can be read once per process each minute.
- Contact reads have no budget of their own. Search has one (ADR-0026, plan decision 143). A busy page could use a lot of Kelpie's quota, and the cache only limits repeats on one item.

### Risks

- The person link `<origin>/people/:id` is assumed from Kelpie's web routes. It is not checked live.
- A workspace with more than one page of people or positions has not been read live. The truncated path is tested only with fakes.
- A removed company answers an empty list, not 404. Kelpie answered 200 with no items for a `company_id` the dummy workspace does not hold. A company Kelpie no longer holds therefore shows "lists no people at this company", not an "item gone" message.

## Alternatives considered

### Store contacts as Lumen Persons or snapshot rows

Rejected. It copies Kelpie data, which AGENTS.md forbids. It also keeps personal data at rest with no reason to hold it.

### Load contacts with the record page

Rejected. Every record page would call Kelpie. A slow or down Kelpie would slow every Vendor page, which ADR-0026 rules out.

### Cache contacts in Postgres with an expiry

Rejected. It writes contact data to disk, which this decision avoids.

### Read contacts with no cache

Rejected. Each open would call Kelpie twice. A busy list would spend Kelpie's quota quickly.

## References

- [ADR-0026](0026-external-references-as-cached-snapshots-behind-providers.md): the reference model and the rule this ADR amends for contacts.
- [ADR-0007](../../apps/literad/docs/adr/0007-people-directory-in-company.md): Persons are internal people, not Kelpie contacts.
- [Kelpie API notes](../architecture/kelpie-api.md), section 6: the people and positions lists.
- Plan §12, decisions 146 to 152.
