---
title: Compliance records at Literad and Nextrad
description: Literad's and Nextrad's choices for the compliance record types. The design of the types is Lumen's.
status: active
updated: 2026-12-23
type: Design
related:
  - ../../../docs/architecture/compliance-design.md
  - plans/plan.md
---

# Compliance records at Literad and Nextrad

These choices are ours alone. [Lumen's compliance design](../../../docs/architecture/compliance-design.md) describes the record types and the coverage view. This page was its §10.

- **Contracting entities.** Literad and Nextrad, created by `make seed` as starter entries in the managed list (ADR-0025). Each is its own APP entity (plan §12, decision 11).
- **Workspace.** All compliance records sit in Company.
- **Frameworks to seed (VEL-568).** The Privacy Act 1988 and the APPs, with the Notifiable Data Breaches scheme as a group inside it, not a Framework of its own. Vendor due diligence (kind `internal`). ISO/IEC 27001:2022. "Contracts" (kind `contract`) for clauses that bind us. None is seeded yet.
- **Control themes.** Company tags for ISO 27001's four themes, if wanted.
- **Sources.** ISO 27001 by number, short title and our own wording. The APPs by link to the OAIC's guidance.
- **Out of scope.** Clinical credentialing (AHPRA and similar) belongs in the Literad product (decision 9). No patient data or HR data in evidence.
- **No programme yet.** No compliance programme is under way (plan §5.6, decision 9). These records let one start without rework.

The owner agreed the workspace and the place of the Notifiable Data Breaches scheme on 2026-12-05 (plan §12, decision 132).
