---
title: Customise the name, mark and colours
description: How to change the product name, the mark and the main colours of your app, and how to check the change.
status: active
updated: 2026-12-23
type: Guide
---

# Customise the name, mark and colours

This guide changes three things: the product name, the mark beside it, and the main colours. They are the fields of the `brand` you pass to `mountLumen` in `src/web/main.tsx`. The [web package's README](../../packages/web/README.md#3-write-the-page) has a complete one. Paths start from your app's folder.

| What | Field of `brand` |
|---|---|
| The product name | `name` |
| The main colour | `colours.accent` |
| The main colour on hover | `colours.accentHover` |
| Text placed on the main colour | `colours.accentFg` |
| The mark beside the name | `Mark`, a React component that draws an SVG |

`mountLumen` checks the brand before it shows anything. A bad brand leaves the page empty, and the browser console names every bad field.

## Change the name

Set `name` to the product name. The check trims spaces from both ends. The name must not be empty.

The name then appears in:

- the shell header, and the drawer title on small screens;
- the browser tab title, set when the app loads;
- the name label on the loading, session error, sign-out error, sign-in, status, not-found and account pages, and the sign-in heading;
- the "Back to" links on those pages.

## Change the colours

1. Choose three colours as six-digit hex values, such as `#0f766e`.
2. Set them in `colours`:
   - `accent` is the main colour. It colours the mark and the main data element.
   - `accentHover` is the main colour on hover. Use a darker shade.
   - `accentFg` is the text placed on `accent`. Its contrast on `accent` must reach 4.5:1 for words to stay readable.

The check does not test contrast. Test the contrast of `accentFg` on `accent` with a contrast tool before you ship.

Lumen's stylesheet has default colours. The app sets yours over them when it loads, so the defaults only show before that.

## Change the mark

Replace the SVG in `Mark`. Keep these three things, so the mark keeps its size and follows the main colour:

- the `size-5` class on the `svg`;
- the `text-accent` class on the `svg`;
- `aria-hidden="true"` on the `svg`.

The mark is decorative. The name beside it carries the meaning, so do not put words in the mark.

## What the name does not change yet

- The messages Lumen shows, such as "Lumen could not load your session" and the refusal messages, still say Lumen.
- The sign-in body text, "Lumen is open to invited people only", still says Lumen.
- The history label for changes the system made still says Lumen.
- Some of the server's own messages and the guide it gives agents may still say Lumen.

The tab shows the `<title>` in your `src/web/index.html` for a moment, before the app loads. Set it to your name.

## Use Tailwind classes

Your own components can use Tailwind's classes. Tailwind scans Vite's `root`, which is `src/web/` in the README's app, and Lumen's screens. A class in a file it does not scan is left out of the CSS, with no error.

To keep components in another folder, name it in your stylesheet with `@source`, and import that stylesheet from `src/web/main.tsx`:

```css
@import "@velvet-tiger/lumen-web/styles.css";
@source "../screens";
```

## Check the change

Check the types and build the UI:

```bash
npx --no-install tsc --project tsconfig.web.json
npx --no-install vite build
```

Then open the app and look at it. Check the shell header, the tab title, the mark's colour and the sign-in page.

`parseBrand(brand)` from `@velvet-tiger/lumen-web` runs the same check in a test. With it, a bad colour fails your tests before it can leave the page blank. The brand must then be in a file of its own, because importing `main.tsx` starts the app.
