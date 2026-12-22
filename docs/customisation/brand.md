---
title: Customise the name, mark and colours
description: How to change the product name, the mark and the main colours of a Lumen instance, and how to check the change.
status: active
updated: 2026-12-22
type: Guide
---

# Customise the name, mark and colours

This guide changes three things: the product name, the mark beside it, and the main colours. Each change is made in `apps/literad/src/web/` only.

## Where each value lives

| What | File | Field |
|---|---|---|
| The product name | `apps/literad/src/web/brand.ts` | `name` |
| The main colour | `apps/literad/src/web/brand.ts` | `colours.accent` |
| The main colour on hover | `apps/literad/src/web/brand.ts` | `colours.accentHover` |
| Text placed on the main colour | `apps/literad/src/web/brand.ts` | `colours.accentFg` |
| The mark beside the name | `apps/literad/src/web/BrandMark.tsx` | the component's SVG |

`apps/literad/src/web/main.tsx` passes the brand to core's `mountLumen`, which checks it before it shows anything. A bad brand leaves the page empty, and the browser console names every bad field.

## Change the name

1. Open `apps/literad/src/web/brand.ts`.
2. Set `name` to the product name. The check trims spaces from both ends. The name must not be empty.

The name then appears in:

- the shell header, and the drawer title on small screens;
- the browser tab title, set when the app loads;
- the name label on the loading, session error, sign-out error, sign-in, status, not-found and account pages, and the sign-in heading;
- the "Back to" links on those pages.

## Change the colours

1. Choose three colours as six-digit hex values, such as `#0f766e`.
2. Set them in `colours` in `apps/literad/src/web/brand.ts`:
   - `accent` is the main colour. It colours the mark and the main data element.
   - `accentHover` is the main colour on hover. Use a darker shade.
   - `accentFg` is the text placed on `accent`. Its contrast on `accent` must reach 4.5:1 for words to stay readable.

The check does not test contrast. Test the contrast of `accentFg` on `accent` with a contrast tool before you ship.

The default colours in the `@theme` block of `packages/web/src/styles.css` are Literad's values. The app sets your colours over them when it loads. The defaults only show before that, so they do not need to match your colours.

## Change the mark

1. Open `apps/literad/src/web/BrandMark.tsx`.
2. Replace the SVG. Keep these three things, so the mark keeps its size and follows the main colour:
   - the `size-5` class on the `svg`;
   - the `text-accent` class on the `svg`;
   - `aria-hidden="true"` on the `svg`.

The mark is decorative. The name beside it carries the meaning, so do not put words in the mark.

## What the name does not change yet

- The message titles and messages Lumen shows, such as "Lumen could not load your session" and the refusal messages in `packages/web/src/api/refusalMessages.ts`, still say Lumen.
- The sign-in body text, "Lumen is open to invited people only", still says Lumen.
- The history label for changes the system made, in `packages/web/src/records/historyLabels.ts`, still says Lumen.
- The tab title shows "Lumen" for a moment before the app loads. The fallback title is in `apps/literad/src/web/index.html`. Change it there.
- This guide does not cover the server. Search `packages/server/src` for the old name before you ship.

## Use Tailwind classes

Tailwind scans `apps/literad/src/web/`, which is Vite's `root`, and core's screens. Keep a component that uses Tailwind classes in `apps/literad/src/web/`, or its classes are missing from the CSS, with no error.

An app outside this repository can keep screens in other folders. It writes its own stylesheet, imports it from its entry file, and names each folder:

```css
@import "@velvet-tiger/lumen-web/styles.css";
@source "../screens";
```

This does not work in `apps/literad/`. Tailwind resolves that `@import` without the `lumen-source` condition, so it looks for a build of the package. That is why `main.tsx` imports the stylesheet itself.

## Check the change

Run these from the repository root. Each must exit with 0:

```bash
make typecheck
make lint
make test
make build
```

`make test` starts Postgres, so Docker must be running.

Then run the app and look at it:

```bash
make dev
```

Open the address Vite prints. Check the shell header, the tab title, the mark's colour and the sign-in page.

`apps/literad/src/web/brand.test.ts` runs `parseBrand` on your brand, so a bad colour fails `make test` before it can leave the page blank.
