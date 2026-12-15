---
title: Customise the name, mark and colours
description: How to change the product name, the mark and the main colours of a Lumen instance, and how to check the change.
status: active
updated: 2026-12-02
type: Guide
---

# Customise the name, mark and colours

This guide changes three things: the product name, the mark beside it, and the main colours. Each change is made in `src/instance/` only.

## Where each value lives

| What | File | Field |
|---|---|---|
| The product name | `src/instance/brand.ts` | `name` |
| The main colour | `src/instance/brand.ts` | `colours.accent` |
| The main colour on hover | `src/instance/brand.ts` | `colours.accentHover` |
| Text placed on the main colour | `src/instance/brand.ts` | `colours.accentFg` |
| The mark beside the name | `src/instance/BrandMark.tsx` | the component's SVG |

`brand.ts` also holds `parseBrand`, the check that runs when the app loads. Leave it as it is.

## Change the name

1. Open `src/instance/brand.ts`.
2. Set `name` to the product name. The check trims spaces from both ends. The name must not be empty.

The name then appears in:

- the shell header, and the drawer title on small screens;
- the browser tab title, set when the app loads;
- the name label on the loading, session error, sign-out error, sign-in, status, not-found and account pages, and the sign-in heading;
- the "Back to" links on those pages.

## Change the colours

1. Choose three colours as six-digit hex values, such as `#0f766e`.
2. Set them in `colours` in `src/instance/brand.ts`:
   - `accent` is the main colour. It colours the mark and the main data element.
   - `accentHover` is the main colour on hover. Use a darker shade.
   - `accentFg` is the text placed on `accent`. Its contrast on `accent` must reach 4.5:1 for words to stay readable.

The check does not test contrast. Test the contrast of `accentFg` on `accent` with a contrast tool before you ship.

The default colours in the `@theme` block of `src/web/styles.css` are Literad's values. The app sets your colours over them when it loads. The defaults only show before that, so they do not need to match your colours.

## Change the mark

1. Open `src/instance/BrandMark.tsx`.
2. Replace the SVG. Keep these three things, so the mark keeps its size and follows the main colour:
   - the `size-5` class on the `svg`;
   - the `text-accent` class on the `svg`;
   - `aria-hidden="true"` on the `svg`.

The mark is decorative. The name beside it carries the meaning, so do not put words in the mark.

## What the name does not change yet

- The message titles and messages Lumen shows, such as "Lumen could not load your session" and the refusal messages in `src/web/api/refusalMessages.ts`, still say Lumen.
- The sign-in body text, "Lumen is open to invited people only", still says Lumen.
- The history label for changes the system made, in `src/web/records/historyLabels.ts`, still says Lumen.
- The tab title shows "Lumen" for a moment before the app loads. The fallback title is in `src/web/index.html`. That file is a core file, so changing it can conflict on an upstream update.
- This guide does not cover the server. Search `src/server` for the old name before you ship.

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

`src/web/shell/adopterBrand.test.tsx` shows how a test swaps the brand for another one. Copy it when you need a test of your own brand.
