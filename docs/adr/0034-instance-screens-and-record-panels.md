---
title: "ADR-0034: An instance's own screens and record panels, passed in as components"
status: accepted
date: 2026-12-22
type: ADR
supersedes: ~
superseded-by: ~
related:
  - 0029-type-declared-layouts-for-the-record-page-and-form.md
  - 0032-lumen-as-npm-packages.md
  - 0033-instance-extensions-as-operations.md
  - ../customisation/web.md
---

# ADR-0034: An instance's own screens and record panels, passed in as components

## Status

Accepted. The owner confirmed the interface on 2026-12-23 (plan §12, decision 197). The code is built and tested (VEL-764, VEL-768). It becomes public API when the packages are published, and is hard to change after that.

## Context

ADR-0032 gives an instance three extension points. The third is web screens and record panels. It decides that a section `shows` a `screen` by key, that a layout can place `panel:<key>`, that the web package takes a map from key to React component, and that there are no UI-only endpoints.

It leaves the interface open: what a component is given, what it may import, and what happens when one is missing or fails. The server and the UI are built apart. So the server can name a key the UI has no component for, and nothing at build time shows it.

## Decision

### The server names a key, and the web holds the component

- A section of the rail may be `shows: { kind: 'screen', screen: '<key>' }`. One section per key. It may be the landing section. A group still holds records sections only.
- A type's layout may place `panel:<key>`, at most once for each type. Placing it is the whole declaration. A type with no layout has no panel, and a layout never has to place one. ADR-0029's other rules stay.
- `mountLumen` takes `screens` and `panels`, each a map from key to component. A key is kebab case. A bad key, or a value that is not a component, stops the app and is named.

### A missing component fails at sign-in

`GET /v1/sections` also serves `panels`, the sorted keys that the layouts place. The web already reads it after sign-in. It then checks every screen and panel key at once. If one has no component, everyone sees the failure page, which names each missing key and says whether it is a screen or a panel. The console has the same message.

The other choice was to fail when someone opens the screen or the record. A panel on a rare type could then stay broken for months.

A component whose key the server never names is not an error. One UI build can then go out before the server that uses it.

### A screen owns every address under its section

- It gets `workspace`, `path`, `search` and `basePath`. `path` is the decoded segments after the section.
- One route holds all of a screen's addresses, so the screen keeps its state as its own address changes.
- Records sections keep their routes. An unknown address in any other section is still Not found.

### A panel gets a narrow copy of the record

- It gets `workspace`, `record` and `reloadRecord`. `record` has `id`, `type`, `title`, `status`, `archived`, `revision` and `fields`. Core's own record type stays private.
- `record` is the same object until the revision changes. A reload that finds nothing new gives no new object, so an effect may depend on it and call `reloadRecord` (VEL-768).
- It shows on the record page only. The form has no save step for it. A form section left with nothing to draw shows no heading.

### Nothing carries over

A screen starts again in another workspace, and a panel in another workspace or record. React keys do this, so an author cannot forget it.

### A failure stays where it is

An error boundary and a Suspense boundary go round each one. A panel that throws leaves the rest of the record page working. The message names the key, and the error goes to the console. A failed screen is tried again on the next navigation, and a failed panel when the record has a new revision or is opened again. A rejected lazy import needs a page reload, because React keeps the rejection.

### The package exports a small kit

| Export | Why it is public |
|---|---|
| `callLumen` | The one way to the API. It refuses a path that is not under `/v1/` on this origin, or that the browser would rewrite, as it does an id of `..` |
| `extensionPath` | Builds an extension's path, by the same rule |
| `useLumenRead` | A read that goes back to loading when its path changes, so one thing's data never shows as another's |
| `ReadStatus`, `refusalMessage` | The same words as core's screens. An extension adds its own by code |
| `ScreenHeading` | The shell moves focus to it. It also takes over the focus of the loading page's heading |
| `Panel` | A card whose heading is at the level its place in the layout gives it |
| `Link`, `useNavigate` | An app that installed `react-router` could get a second copy, which core's router does not know. Both take an address in this app that starts with `/`, and throw on a relative or outside one |

The package also exports the types `ScreenProps`, `PanelProps`, `PanelRecord`, `ComponentWorkspace`, `LumenRequest`, `LumenResult`, `ReadState`, `RefusalMessages`, `LinkProps`, `Navigate` and `MountLumenOptions`. All are declared for an instance, and none is core's own exported again. So a change inside core cannot change them unseen (VEL-768).

`callLumen` takes `read`, a function from `unknown` to the value. So no Zod type is in the interface, and an app may use another version or another library. `Link` and `useNavigate` have types of their own for the same reason.

### Left out

Each can be added without changing a screen or panel written now.

- Buttons, form fields and dialogs. Core's own are not ready to be public API.
- A panel on the form, on a list or on the settings page.
- A screen inside a group of the rail, and a screen outside a workspace.
- Request headers. So a screen cannot send `If-Match`, and cannot update or archive one of core's records. An extension's operation can, through `core.records`.
- File upload and download.
- Changing or replacing one of core's own screens.
- An icon of the instance's own.

## Consequences

### Positive

- An adopter adds a screen or a panel without editing core.
- A screen can do nothing an agent cannot, because both use the same routes.
- Core can change its router, its schemas and its record type without breaking an app.

### Negative

- The server and the UI must be released together when a key is added. If the server goes first, nobody can use the app until the UI follows.
- React is part of the public API, as a peer dependency.
- Without a form kit, an instance's forms look like core's only if its author copies the classes.

### Risks

- **An address with a segment that starts with a dot does not load directly.** The server answers such a path with a JSON 404, so that it never serves a hidden file (`packages/server/src/webBundle.ts`). A link to it inside the app works. The README says not to use one.
- **A screen is trusted code.** It runs in the page with the person's session, and can do whatever they can. `callLumen` prevents a mistake, not an attack: a component can call `fetch` itself. Only code review catches that.
- **A tab left open across a release** can meet a panel key it has no component for. That panel then shows the failure message, and the rest of the page works.

## Alternatives considered

### A panel is declared apart from its layout

Not chosen. A type would name its panels and its layout would have to place each one, as with fields. The second list adds a way to be wrong and says nothing new.

### Export core's own API client and components

Not chosen. Every change to them would be a breaking one.

### Load screens at run time from a folder or an address

Not chosen. Nothing could check the keys at build time or the code in review, and the page would run script from elsewhere.

## References

- [ADR-0032](0032-lumen-as-npm-packages.md), "The three extension points"
- [The guide](../customisation/web.md)
- `packages/web/src/instance/`, `packages/server/src/instance/sections.ts`, `packages/server/src/records/recordLayout.ts`
