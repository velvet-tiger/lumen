---
title: "ADR-0001: Lumen is a new application, not built on Kelpie"
status: accepted
date: 2026-11-28
type: ADR
supersedes: ~
superseded-by: ~
related:
  - ../plans/plan.md
---

# ADR-0001: Lumen is a new application, not built on Kelpie

## Status

Accepted, 2026-11-28. Recorded as decision 1 in the plan's §12.

## Context

Kelpie is our CRM. It already has much of what Lumen needs: workspaces with members and roles, a handbook, MCP with OAuth across several workspaces, API keys, webhooks, custom fields, and a module system for private extensions. Lumen could be built as a Kelpie assembly with private modules and reuse all of it.

Against that:

- Kelpie's core is a CRM. Its core modules (deals, enquiries, raises and more) would come with it.
- Kelpie's custom object types are specified but not built.
- Kelpie has its own auth. Lumen is planned on Better Auth (pending the VEL-513 spike).
- Lumen's model is internal knowledge with revisions, review dates and proposals. It differs from Kelpie's.
- Kelpie is busy with its own packaging work. Coupling the two release cycles would slow both.

## Decision

Lumen is a new application in its own repository. It does not depend on Kelpie's packages.

It keeps Kelpie's patterns where they fit:

- the same stack family (TypeScript, Hono, PostgreSQL, Drizzle, React)
- the rule that the UI and agents use one API
- an explicit workspace on every call from a credential that reaches several workspaces.

Lumen links to Kelpie Cloud for external people and companies (plan §8).

## Consequences

### Positive

- Lumen's model, auth and release cycle are its own.
- No CRM features to carry or hide.

### Negative

- Lumen builds its own workspaces, API keys, MCP server and OAuth, which Kelpie already has.
- Staff use two apps, so the UI should feel familiar across them.

### Risks

- Lumen and Kelpie drift apart on shared ideas such as handbook pages. The plan makes Lumen's handbook canonical to limit this.

## Alternatives considered

### Lumen as a Kelpie assembly with private modules

Reuses the most. Rejected because Kelpie's CRM core comes with it, and the release cycles would be coupled.

### Lumen's types as Kelpie custom object types

Would make Lumen part of one product. Rejected for now because Kelpie's custom object types are not built.

## References

- Plan §1 (boundary with Kelpie), §8 (Kelpie integration), §12 (decision 1).
- Kelpie's module system, MCP OAuth and security docs, in the Kelpie docs folder on the maintainer's machine.
