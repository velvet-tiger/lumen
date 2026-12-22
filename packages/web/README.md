# @velvet-tiger/lumen-web

The web UI of Lumen, a context layer that people and agents share, as a React library. `@velvet-tiger/lumen-server` serves it and holds the API it calls.

> **For testing only.** Do not run a real service on this version. The README of `@velvet-tiger/lumen-server` gives the two reasons: an unpatched `@better-auth/oauth-provider`, and sign-in rate limits that do not work behind a proxy.

## Set up

You build the UI with your own Vite and Tailwind. Start with steps 1 to 4 in the README of `@velvet-tiger/lumen-server`. They make the app these files go in, and pack both packages into its folder. The packages are not on npm yet.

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

## Entries

| Import | For |
|---|---|
| `@velvet-tiger/lumen-web` | `mountLumen`, `parseBrand` and the `Brand` type |
| `@velvet-tiger/lumen-web/styles.css` | Tailwind, the design tokens and the fonts |

## Licence

MIT. See `LICENSE`. IBM Plex Sans and IBM Plex Mono are under the SIL Open Font License 1.1. Their licences are beside the font files.
