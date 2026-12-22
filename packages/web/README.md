# @velvet-tiger/lumen-web

The web UI of Lumen, a context layer that people and agents share, as a React library. `@velvet-tiger/lumen-server` serves it and holds the API it calls.

> **For testing only.** Do not run a real service on this version. The README of `@velvet-tiger/lumen-server` gives the reason: sign-in rate limits that do not work behind a proxy.

## Set up

You build the UI with your own Vite and Tailwind. Start with steps 1 to 4 in the README of `@velvet-tiger/lumen-server`. They make the app these files go in, and pack the packages into its folder. The packages are not on npm yet.

### 1. Install

```bash
npm install ./velvet-tiger-lumen-web-0.0.0.tgz react react-dom
npm install --save-dev vite @vitejs/plugin-react @tailwindcss/vite @types/react @types/react-dom
```

### 2. Configure Vite and TypeScript

The proxy sends the API's paths to the server in development. Create `vite.config.ts`:

```ts
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const api = 'http://localhost:3000'

export default defineConfig({
  root: 'src/web',
  plugins: [react(), tailwindcss()],
  build: { outDir: '../../dist/web', emptyOutDir: true },
  server: { proxy: { '/v1': api, '/mcp': api, '/healthz': api, '/.well-known/': api, '/oauth/': api } },
})
```

The UI needs its own TypeScript settings. Create `tsconfig.web.json`:

```json
{
  "compilerOptions": {
    "target": "es2023",
    "module": "esnext",
    "moduleResolution": "bundler",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "jsx": "react-jsx",
    "types": ["vite/client"],
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "verbatimModuleSyntax": true,
    "allowImportingTsExtensions": true
  },
  "include": ["src/web", "src/screens", "vite.config.ts"]
}
```

### 3. Write the page

Lumen renders into the element with the id `root`. Create `src/web/index.html`:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Acme Notes</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./main.tsx"></script>
  </body>
</html>
```

The `@source` line is for your own screens outside Vite's root. Create `src/web/styles.css`:

```css
@import "@velvet-tiger/lumen-web/styles.css";
@source "../screens";
```

Tailwind scans Vite's `root` by itself. It scans no other folder unless `@source` names it. A class it never sees is left out of the CSS with no error.

`mountLumen` takes your name, colours and mark. Create `src/web/main.tsx`:

```tsx
import { mountLumen } from '@velvet-tiger/lumen-web'
import './styles.css'

mountLumen({
  brand: {
    name: 'Acme Notes',
    colours: { accent: '#1d4ed8', accentHover: '#1e40af', accentFg: '#ffffff' },
    Mark: () => (
      <svg viewBox="0 0 20 20" className="size-5 text-accent" aria-hidden="true">
        <circle cx="10" cy="10" r="8" fill="currentColor" />
      </svg>
    ),
  },
})
```

Your own components can use Tailwind's classes and this package's colours, such as `text-ink-muted` and `bg-surface`.

### 4. Build or develop

Check the types, then build into `dist/web`, where the server finds the page:

```bash
npx --no-install tsc --project tsconfig.json
npx --no-install tsc --project tsconfig.web.json
npx --no-install vite build
```

Then go on with step 6 of the server's README.

While you work on the UI, run the dev server beside the Lumen server. Open the address it prints, which is `http://localhost:5173`. Sign-in works there once `BETTER_AUTH_URL` is that address and the Google client has its redirect URI.

```bash
npx --no-install vite
```

## Add a screen

A **screen** is a page of your own in the app's menu. You write it as a React component. Lumen draws the menu and the bar around it, and gives it the API.

This one lists the rotas of the extension in "Add a route and a tool", in the server's README. Do those steps first.

1. Write the screen. Create `src/screens/RotaScreen.tsx`:

   ```tsx
   import { useState } from 'react'
   import type { FormEvent } from 'react'
   import { callLumen, extensionPath, Link, ReadStatus, refusalMessage, ScreenHeading, useLumenRead, useNavigate } from '@velvet-tiger/lumen-web'
   import type { ScreenProps } from '@velvet-tiger/lumen-web'
   import { z } from 'zod'

   const rotaSchema = z.object({ id: z.string(), title: z.string() })
   const rotasSchema = z.object({ rotas: z.array(rotaSchema), total: z.number() })
   const messages = { title_taken: 'Another rota has that title.' }

   export function RotaScreen({ workspace, path, basePath }: ScreenProps) {
     const [id] = path

     return id === undefined ? (
       <RotaList workspace={workspace} basePath={basePath} />
     ) : (
       <OneRota path={extensionPath('rota', workspace.slug, `/rotas/${encodeURIComponent(id)}`)} basePath={basePath} />
     )
   }

   function RotaList({ workspace, basePath }: Pick<ScreenProps, 'workspace' | 'basePath'>) {
     const { state } = useLumenRead(extensionPath('rota', workspace.slug, '/rotas'), rotasSchema.parse)

     return (
       <div className="flex flex-col gap-4">
         <ScreenHeading>Rotas in {workspace.name}</ScreenHeading>
         <ReadStatus state={state} what="the rotas" />
         {state.kind === 'loaded' ? (
           <ul className="rounded-lg border border-border bg-surface p-3">
             {state.value.rotas.map((rota) => (
               <li key={rota.id}>
                 <Link className="text-accent" to={`${basePath}/${encodeURIComponent(rota.id)}`}>
                   {rota.title}
                 </Link>
               </li>
             ))}
           </ul>
         ) : null}
         {workspace.role === 'viewer' ? null : <AddRota slug={workspace.slug} basePath={basePath} />}
       </div>
     )
   }

   function AddRota({ slug, basePath }: { readonly slug: string; readonly basePath: string }) {
     const navigate = useNavigate()
     const [title, setTitle] = useState('')
     const [problem, setProblem] = useState('')

     const add = async (event: FormEvent) => {
       event.preventDefault()

       try {
         const result = await callLumen({ method: 'POST', path: extensionPath('rota', slug, '/rotas'), body: { title } }, rotaSchema.parse)

         if (result.kind === 'refused') {
           setProblem(refusalMessage(result.error, messages))
         } else {
           navigate(`${basePath}/${encodeURIComponent(result.value.id)}`)
         }
       } catch (error) {
         setProblem(error instanceof Error ? error.message : String(error))
       }
     }

     return (
       <form className="flex gap-2" onSubmit={(event) => void add(event)}>
         <label>
           Title <input className="rounded-md border border-border-strong bg-surface px-2" value={title} onChange={(event) => setTitle(event.target.value)} />
         </label>
         <button className="rounded-md bg-primary px-3 text-primary-foreground" type="submit">
           Add
         </button>
         {problem === '' ? null : (
           <p role="alert" className="text-danger">
             {problem}
           </p>
         )}
       </form>
     )
   }

   function OneRota({ path, basePath }: { readonly path: string; readonly basePath: string }) {
     const { state } = useLumenRead(path, rotaSchema.parse)

     return (
       <div className="flex flex-col gap-4">
         <ScreenHeading>{state.kind === 'loaded' ? state.value.title : 'Rota'}</ScreenHeading>
         <ReadStatus state={state} what="the rota" />
         <Link className="text-accent" to={basePath}>
           All rotas
         </Link>
       </div>
     )
   }
   ```

2. Add a section for it to `sections` in `src/server/instance.ts`, before the settings section:

   ```ts
   { slug: 'rota', label: 'Rota', icon: 'list-checks', shows: { kind: 'screen', screen: 'rota' } },
   ```

3. Import `RotaScreen` from `../screens/RotaScreen.tsx` in `src/web/main.tsx`, and pass it to `mountLumen` under the same key:

   ```tsx
   screens: { rota: RotaScreen },
   ```

4. Build the UI and start the server again. "Rota" is in the menu, at `/w/head-office/rota`.

A section whose key has no component stops the app for everyone at sign-in. The page names the key. So ship the server and the UI together.

### What a screen gets

| Prop | Holds |
|---|---|
| `workspace` | Its `id`, `slug` and `name`, and the person's `role`: `owner`, `editor` or `viewer` |
| `path` | The address after the section, one decoded segment each. Empty at the section itself |
| `search` | The query string, as `URLSearchParams` |
| `basePath` | The section's own address. Start each link with it |

- A screen has every address under its section, so it also decides what an unknown one shows.
- It keeps its state as its own address changes. It starts again in another workspace.
- Show a `ScreenHeading` in every state, loading included. Lumen moves focus to it after a navigation, so a screen reader says where the person is.
- Use `role` to decide what to offer. The server checks every request.

## Add a panel

A **panel** is a part of your own on a record's page. The layout of the record's type says where it goes. It does not show on the form.

This one shows the rotas that name a person. It follows "Add a screen".

1. Write the panel. Create `src/screens/RotaPanel.tsx`:

   ```tsx
   import { extensionPath, Panel, ReadStatus, useLumenRead } from '@velvet-tiger/lumen-web'
   import type { PanelProps } from '@velvet-tiger/lumen-web'
   import { z } from 'zod'

   const rotasSchema = z.object({ rotas: z.array(z.object({ id: z.string(), title: z.string() })) })

   export function RotaPanel({ workspace, record }: PanelProps) {
     // The first 100 rotas, which is what the route gives.
     const { state } = useLumenRead(extensionPath('rota', workspace.slug, '/rotas'), rotasSchema.parse)
     const named = state.kind === 'loaded' ? state.value.rotas.filter((rota) => rota.title.includes(record.title)) : []

     return (
       <Panel title="Rotas">
         <ReadStatus state={state} what="the rotas" />
         {state.kind === 'loaded' && named.length === 0 ? <p className="text-ink-muted">No rota names {record.title}.</p> : null}
         <ul>
           {named.map((rota) => (
             <li key={rota.id}>{rota.title}</li>
           ))}
         </ul>
       </Panel>
     )
   }
   ```

2. Write a layout that places it, as `panel:` and its key. A layout must also place every other item the type has. Create `src/server/personLayout.ts`:

   ```ts
   import type { RecordLayout } from '@velvet-tiger/lumen-server'

   export const PERSON_LAYOUT: RecordLayout = {
     sections: [
       {
         columns: [
           ['field:email', 'field:title', 'field:team', 'field:manager', 'field:employment', 'field:startDate', 'field:endDate', 'field:location', 'field:timezone', 'body', 'panel:rota', 'ownedRecords'],
           ['status', 'owner', 'tags', 'reviewBy', 'classification', 'updated', 'links', 'attachments', 'history'],
         ],
         widths: [2, 1],
       },
     ],
   }
   ```

3. Import `PERSON_LAYOUT` from `./personLayout.ts` in `src/server/instance.ts`. In `recordTypes`, put this in place of `PERSON_TYPE`:

   ```ts
   { ...PERSON_TYPE, layout: PERSON_LAYOUT }
   ```

4. Import `RotaPanel` from `../screens/RotaPanel.tsx` in `src/web/main.tsx`, and pass it to `mountLumen`:

   ```tsx
   panels: { rota: RotaPanel },
   ```

5. Build the UI and start the server again. Open a person.

A panel gets `workspace`, as a screen does, and:

| Prop | Holds |
|---|---|
| `record` | Its `id`, `type`, `title`, `status`, `archived`, `revision` and `fields`. The same object until the revision changes, so an effect may depend on it |
| `reloadRecord` | Call it after a change that may have altered the record |

## What screens and panels may use

| Export | Does |
|---|---|
| `callLumen(request, read)` | Sends one request with the person's session. `request` is `{ method, path, body, signal }`. `path` starts with `/v1/` |
| `extensionPath(namespace, workspaceSlug, path)` | The path of your extension's route in a workspace |
| `useLumenRead(path, read)` | Reads a path, and again when the path changes. Gives `state` and `reload` |
| `ReadStatus` | What to show while a read loads, fails or is refused. Takes `state`, `what` to name the thing read, such as `the rotas`, and your own `messages` by refusal code, which you may leave out |
| `refusalMessage(code, own)` | Words for a refusal code: yours from `own`, or Lumen's |
| `ScreenHeading` | The title of a screen, as its children |
| `Panel` | The card of a panel. Takes `title`, a string, and its children |
| `Link`, `useNavigate` | Moving to another page of the app. Each takes an address that starts with `/`, such as `${basePath}/new`, and throws on any other. `navigate(address, { replace: true })` leaves no step to go back to, and moves no focus. For another site, use `<a>`. Do not install `react-router` |

- `read` gets the answer as `unknown`, and returns your value or throws. A Zod schema's `parse` is one.
- A refusal is an answer: `{ kind: 'refused', status, error, body }`. A server error, no connection, or an answer `read` refuses throws. Catch those from `callLumen`. `useLumenRead` puts them in `state`.
- Encode each value you put in a path with `encodeURIComponent`. A path the browser would rewrite is refused, such as one with a space or with an id of `..`.
- A component may come from React's `lazy`. Lumen shows a loading state. If the import fails, only loading the page again tries it again.
- Do not put a value that starts with a dot at the start of a segment of an address, such as an id of `.draft`. A link to it works, and loading the page there gives a 404.
- A screen or panel that throws shows a message with its key, and the rest of the page works. The error is in the browser's console. An error in an event handler is yours to catch.
- Every other part of Lumen's UI is private, its buttons and form fields included.
- A screen is your own code, running as the person who is signed in. It can do whatever they can. Do not put text from a record into `dangerouslySetInnerHTML`, or an address from one into a link you have not checked.

## Update

This package and `@velvet-tiger/lumen-server` always have the same version. Update both at once, with the steps in "Update Lumen" in the server's README. The changelog for both is `CHANGELOG.md` in the server package.

## Entries

| Import | For |
|---|---|
| `@velvet-tiger/lumen-web` | `mountLumen`, `parseBrand`, the `Brand` type, and what [screens and panels](#what-screens-and-panels-may-use) use |
| `@velvet-tiger/lumen-web/styles.css` | Tailwind, the design tokens and the fonts |

## Licence

MIT. See `LICENSE`. IBM Plex Sans and IBM Plex Mono are under the SIL Open Font License 1.1. Their licences are beside the font files.
