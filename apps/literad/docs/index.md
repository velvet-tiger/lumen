---
title: Literad's Lumen
description: Start here for the docs of Literad's own Lumen app. What each page holds, and where the work is tracked.
status: active
updated: 2026-12-23
type: Index
---

# Literad's Lumen

These docs are about the app in `apps/literad/`, which Literad and Nextrad use. The docs about Lumen itself are in [`docs/`](../../../docs/index.md).

| Page | Holds |
|---|---|
| [`product.md`](product.md) | Who uses this app, what it holds, and its workspaces |
| [`customising.md`](customising.md) | What is particular to this app when you follow Lumen's customisation guides |
| [`compliance.md`](compliance.md) | Our choices for the compliance records |
| [`plans/state-tracker.md`](plans/state-tracker.md) | What is built, and what to work on next. Read this first |
| [`plans/plan.md`](plans/plan.md) | The full plan. Its §12 is the record of decisions |
| [`adr/`](adr/index.md) | Decisions about this app alone |
| [`../README.md`](../README.md) | How to run it, set up sign-in and workspaces, and take access away |

The plan and the state tracker cover Lumen's packages too, because Lumen began as this project.

## Work tracking

Work is tracked in Linear: workspace **velvet-tiger**, team **Velvet-tiger** (key `VEL`), project **Lumen** (`P-VEL-8`), milestones L0 to L4. Ask the maintainer for access. Each issue says what done looks like, and lists the issues that block it. Name the issue in every commit message and pull request title, for example `VEL-515: Scaffold the app`.

## Material outside this repository

Some docs cite material on the maintainer's machine. It will not exist in another clone, and code must never depend on it.

| Cited as | What it is |
|---|---|
| The Literad working folder | The folder that holds this repository at `projects/lumen/lumen`. Not version controlled. Not to be confused with the Literad *workspace* inside Lumen |
| Literad design (§9, §14) | The design of the Literad product, `docs/literad/design.md` in the Literad working folder |
| Kelpie docs | Kelpie's specs, in the Kelpie folder beside the Literad working folder (`~/working/velvet-tiger/kelpie`) |
| The Ravana codebase | `projects/ravana/ravana` in the Literad working folder. Its docs pattern (context, architecture, ADRs, plans, state tracker) is the one used here |
