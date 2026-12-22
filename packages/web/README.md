# @velvet-tiger/lumen-web

The web UI of Lumen, a context layer that people and agents share, as a React library. [`@velvet-tiger/lumen-server`](https://www.npmjs.com/package/@velvet-tiger/lumen-server) serves it and holds the API it calls.

> **For testing only.** The server package still installs an unpatched `@better-auth/oauth-provider`. Its README says what that means. Do not run a real service on this version.

## Set up

You build the UI with your own Vite and Tailwind.

```bash
npm install @velvet-tiger/lumen-web react react-dom
npm install --save-dev vite @vitejs/plugin-react @tailwindcss/vite @types/react @types/react-dom
```

1. Add both plugins to `vite.config.ts`, and send the API's paths to the server in development:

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

2. Write `src/web/styles.css`:

   ```css
   @import "@velvet-tiger/lumen-web/styles.css";

   /* Every folder outside Vite's root that holds your own screens. */
   @source "../screens";
   ```

   Tailwind scans Vite's `root` by itself. It scans no other folder unless `@source` names it. A class it never sees is left out of the CSS with no error.

3. Write `src/web/main.tsx`. The page needs an element with the id `root`.

   ```tsx
   import { mountLumen } from '@velvet-tiger/lumen-web'
   import './styles.css'

   mountLumen({
     brand: {
       name: 'Acme Notes',
       colours: { accent: '#1d4ed8', accentHover: '#1e40af', accentFg: '#ffffff' },
       Mark: () => <svg viewBox="0 0 20 20" className="size-5 text-accent" aria-hidden="true"><circle cx="10" cy="10" r="8" fill="currentColor" /></svg>,
     },
   })
   ```

Your own components can use Tailwind's classes and this package's colours, such as `text-ink-muted` and `bg-surface`.

## Entries

| Import | For |
|---|---|
| `@velvet-tiger/lumen-web` | `mountLumen`, `parseBrand` and the `Brand` type |
| `@velvet-tiger/lumen-web/styles.css` | Tailwind, the design tokens and the fonts |

## Licence

MIT. See `LICENSE`. IBM Plex Sans and IBM Plex Mono are under the SIL Open Font License 1.1. Their licences are beside the font files.
