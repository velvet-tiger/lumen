/**
 * The app `verify-packages.ts` installs the packed packages into: the smallest
 * one that uses every public entry. Its names are made up. It follows the two
 * package READMEs, so a step missing there fails here.
 */

/** A Tailwind class only this app's screen uses, in a folder Tailwind finds through the app's own `@source`. */
export const APP_ONLY_CLASS = 'skew-x-[13deg]'
/** A class on one of core's design tokens that core itself never uses, so it proves core's theme reaches the app. */
export const APP_THEME_CLASS = 'bg-warning-line'

export type AppSettings = {
  /** The path or version of each package under test, by name. */
  readonly packages: Readonly<Record<string, string>>
  /** This repository's versions of what the app shares with the packages, by name. */
  readonly versions: Readonly<Record<string, string>>
  /** The lines of `.env.local`, which must beat `.env`. */
  readonly environment: Readonly<Record<string, string>>
}

const INSTANCE = `import { fileURLToPath } from 'node:url'
import { PERSON_TYPE, VENDOR_TYPE } from '@velvet-tiger/lumen-server'
import type { ServerInstance } from '@velvet-tiger/lumen-server'
import { VEHICLE_TYPE } from './vehicleType.ts'

export const instance: ServerInstance = {
  settings: {
    seedWorkspaces: [{ slug: 'head-office', name: 'Head office' }],
    starterTags: ['Facilities'],
    starterContractingEntities: [{ key: 'acme', name: 'Acme' }],
    legacyContractingEntities: {},
  },
  recordTypes: [PERSON_TYPE, VENDOR_TYPE, VEHICLE_TYPE],
  sections: {
    sections: [
      { slug: 'people', label: 'People', icon: 'users', shows: { kind: 'records', recordType: 'person' } },
      { slug: 'vendors', label: 'Vendors', icon: 'boxes', shows: { kind: 'records', recordType: 'vendor' } },
      { slug: 'vehicles', label: 'Vehicles', icon: 'folder-kanban', shows: { kind: 'records', recordType: 'vehicle' } },
      { slug: 'settings', label: 'Settings', icon: 'settings', shows: { kind: 'settings' } },
    ],
    landingSection: 'vendors',
  },
  migrationsFolder: fileURLToPath(new URL('./db/migrations', import.meta.url)),
}
`

const VEHICLE = `import type { RecordTypeDefinition } from '@velvet-tiger/lumen-server'
import { visibleText } from '@velvet-tiger/lumen-server'
import { z } from 'zod'

export const VEHICLE_TYPE: RecordTypeDefinition = {
  name: 'vehicle',
  description: 'A vehicle we run.',
  fields: z.object({ plate: visibleText(z.string().trim().min(1).max(20)).meta({ title: 'Plate' }) }).strict(),
  statuses: ['active', 'sold'],
  reviewIntervalMonths: 12,
  hasClassification: false,
  ownerRequired: true,
  links: [],
}

// Fails the typecheck if the package's types arrive as \`any\`.
// @ts-expect-error a type's name is text
export const nameIsText: number = VEHICLE_TYPE.name
`

const SCHEMA = `import { workspace } from '@velvet-tiger/lumen-server/schema'
import { pgTable, text } from 'drizzle-orm/pg-core'

export const acmeRota = pgTable('acme_rota', {
  id: text().primaryKey(),
  workspaceId: text().notNull().references(() => workspace.id),
})
`

const SERVER = `import { fileURLToPath } from 'node:url'
import { startLumenServer } from '@velvet-tiger/lumen-server'
import { instance } from './instance.ts'

await startLumenServer({ instance, webDirectory: fileURLToPath(new URL('../../dist/web', import.meta.url)) })
`

const WORKER = `import { startLumenWorker } from '@velvet-tiger/lumen-server'
import { instance } from './instance.ts'

await startLumenWorker({ instance })
`

/** What an adopter's test would do, with no test runner installed. */
const MIGRATIONS_CHECK = `import { migrateScratchDatabase } from '@velvet-tiger/lumen-server/testing'
import { instance } from './instance.ts'

const { declared, applied } = await migrateScratchDatabase(instance)

if (declared.length !== 1 || applied.length !== 1) {
  throw new Error(\`Expected one migration, declared and applied. Got \${declared.length} and \${applied.length}.\`)
}
`

const MAIN = `import { mountLumen } from '@velvet-tiger/lumen-web'
import { createRoot } from 'react-dom/client'
import { RotaScreen } from '../screens/RotaScreen.tsx'
import { brand } from './brand.tsx'
import './styles.css'

const root = document.getElementById('root')

if (window.location.pathname === '/rota' && root !== null) {
  createRoot(root).render(<RotaScreen />)
} else {
  mountLumen({ brand })
}
`

const BRAND = `import type { Brand } from '@velvet-tiger/lumen-web'

export const brand: Brand = {
  name: 'Acme Notes',
  colours: { accent: '#1d4ed8', accentHover: '#1e40af', accentFg: '#ffffff' },
  Mark: () => <svg viewBox="0 0 20 20" className="size-5 text-accent" aria-hidden="true" />,
}

// Fails the typecheck if the package's types arrive as \`any\`.
// @ts-expect-error a brand's name is text
export const nameIsText: number = brand.name
`

const SCREEN = `export function RotaScreen() {
  return <p className="${APP_ONLY_CLASS} ${APP_THEME_CLASS}">Rota</p>
}
`

const STYLES = `@import "@velvet-tiger/lumen-web/styles.css";
@source "../screens";
`

const HTML = `<!doctype html>
<html lang="en">
  <head><meta charset="UTF-8" /><title>Acme Notes</title></head>
  <body><div id="root"></div><script type="module" src="./main.tsx"></script></body>
</html>
`

const VITE = `import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const api = \`http://localhost:\${process.env.API_PORT}\`

export default defineConfig({
  root: 'src/web',
  plugins: [react(), tailwindcss()],
  build: { outDir: '../../dist/web', emptyOutDir: true },
  server: { proxy: { '/v1': api, '/mcp': api, '/healthz': api, '/.well-known/': api, '/oauth/': api } },
})
`

const STRICT = { target: 'es2023', noEmit: true, strict: true, skipLibCheck: true, allowImportingTsExtensions: true, verbatimModuleSyntax: true }

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

function manifest({ packages, versions }: AppSettings): string {
  const pick = (...names: readonly string[]) =>
    Object.fromEntries(
      names.map((name) => {
        const version = versions[name]

        if (version === undefined) {
          throw new Error(`No package.json here names a version of ${name}.`)
        }

        return [name, version]
      }),
    )

  return json({
    name: 'acme-notes',
    version: '1.0.0',
    private: true,
    type: 'module',
    lumen: { instance: './src/server/instance.ts', schema: './src/server/db/schema.ts' },
    dependencies: { ...packages, ...pick('drizzle-orm', 'react', 'react-dom', 'zod') },
    devDependencies: pick('@tailwindcss/vite', '@types/node', '@types/react', '@types/react-dom', '@vitejs/plugin-react', 'drizzle-kit', 'typescript', 'vite'),
  })
}

function environmentFile(environment: Readonly<Record<string, string>>): string {
  return Object.entries(environment)
    .map(([name, value]) => `${name}="${value}"\n`)
    .join('')
}

/** Every file of the app, by its path in the app's folder. */
export function appFiles(settings: AppSettings): Readonly<Record<string, string>> {
  return {
    'package.json': manifest(settings),
    'tsconfig.json': json({
      compilerOptions: { ...STRICT, module: 'nodenext', moduleResolution: 'nodenext', types: ['node'] },
      include: ['src/server', 'vite.config.ts'],
    }),
    'tsconfig.web.json': json({
      compilerOptions: { ...STRICT, module: 'esnext', moduleResolution: 'bundler', lib: ['ES2023', 'DOM', 'DOM.Iterable'], jsx: 'react-jsx', types: ['vite/client'] },
      include: ['src/web', 'src/screens'],
    }),
    'vite.config.ts': VITE,
    // Nothing listens on port 1, so a command that reads this one first fails.
    '.env': environmentFile({ DATABASE_URL: 'postgres://localhost:1/wrong' }),
    '.env.local': environmentFile(settings.environment),
    'src/server/instance.ts': INSTANCE,
    'src/server/vehicleType.ts': VEHICLE,
    'src/server/db/schema.ts': SCHEMA,
    'src/server/db/migrations/meta/_journal.json': json({ version: '7', dialect: 'postgresql', entries: [] }),
    'src/server/server.ts': SERVER,
    'src/server/worker.ts': WORKER,
    'src/server/checkMigrations.ts': MIGRATIONS_CHECK,
    'src/web/index.html': HTML,
    'src/web/main.tsx': MAIN,
    'src/web/brand.tsx': BRAND,
    'src/web/styles.css': STYLES,
    'src/screens/RotaScreen.tsx': SCREEN,
  }
}
