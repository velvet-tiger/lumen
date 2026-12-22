/**
 * The app `verify-packages.ts` installs the packed packages into. Its files are
 * the code blocks in the two package READMEs, so a step missing there fails
 * here. Whatever the READMEs do not say is a named substitution or an extra
 * file, below.
 */

/** A Tailwind class only this app's screen uses, in a folder Tailwind finds through the app's own `@source`. */
export const APP_ONLY_CLASS = 'skew-x-[13deg]'
/** A class on one of core's design tokens that core itself never uses, so it proves core's theme reaches the app. */
export const APP_THEME_CLASS = 'bg-warning-line'

/** A check that failed. Reported as a message rather than a stack. */
export class VerifyError extends Error {
  override readonly name = 'VerifyError'
}

export function check(passed: boolean, problem: string): asserts passed {
  if (!passed) {
    throw new VerifyError(problem)
  }
}

/** Files by their path in the app's folder. */
export type AppFiles = Readonly<Record<string, string>>

/** The heading that ends the steps for an app with no tables of its own. */
const TABLE_HEADING = '## Add a table'
/** The heading that ends the steps for an app with a table and no routes or tools of its own. */
const EXTENSION_HEADING = '## Add a route and a tool'
/** The heading that ends the steps for an app that points at no other system. */
const PROVIDER_HEADING = '## Point at items in another system'

/** The headings that end the web README's steps for every app, and for one with a screen of its own. The last ends those for a panel. */
const SCREEN_HEADING = '## Add a screen'
const PANEL_HEADING = '## Add a panel'
const COMPONENT_USES_HEADING = '## What screens and panels may use'

function splitAt(text: string, heading: string): readonly [string, string] {
  const [before, after, ...others] = text.split(`${heading}\n`)
  check(before !== undefined && after !== undefined && others.length === 0, `A README has no single "${heading}" section.`)

  return [before, after]
}

/** The server README's steps for every app, and for one that adds a table, then a route and a tool over it, then a provider. */
export function splitReadme(readme: string): { readonly setUp: string; readonly table: string; readonly extension: string; readonly provider: string } {
  const [setUp, afterSetUp] = splitAt(readme, TABLE_HEADING)
  const [table, afterTable] = splitAt(afterSetUp, EXTENSION_HEADING)
  const [extension, provider] = splitAt(afterTable, PROVIDER_HEADING)

  return { setUp, table, extension, provider }
}

/** The web README's steps for every app, and for one that adds a screen, then a panel. */
export function splitWebReadme(readme: string): { readonly setUp: string; readonly screen: string; readonly panel: string } {
  const [setUp, afterSetUp] = splitAt(readme, SCREEN_HEADING)
  const [screen, afterScreen] = splitAt(afterSetUp, PANEL_HEADING)
  const [panel] = splitAt(afterScreen, COMPONENT_USES_HEADING)

  return { setUp, screen, panel }
}

/**
 * The files a README tells its reader to write: each code block under a line
 * that ends with the file's path, as in "Create `src/server/server.ts`:".
 */
export function readmeFiles(readme: string): AppFiles {
  const files: Record<string, string> = {}

  for (const [, path = '', indent = '', body = ''] of readme.matchAll(/`([^`\s]+)`:\n\n( *)```\w+\n(.*?\n)\2```\n/gsu)) {
    check(!(path in files), `A README gives ${path} twice.`)
    files[path] = body.replaceAll(new RegExp(`^${indent}`, 'gmu'), '')
  }

  check(Object.keys(files).length > 0, 'A README gives no files.')

  return files
}

/** The lines of a README's shell blocks that start with `start`, split into arguments. */
function shellLines(readme: string, start: string): readonly (readonly string[])[] {
  return readme
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith(start))
    .map((line) => line.slice(start.length).split(' '))
}

export type Installs = { readonly dependencies: readonly string[]; readonly devDependencies: readonly string[] }

/** What the READMEs' `npm install` lines name. */
export function readmeInstalls(readme: string): Installs {
  const lines = shellLines(readme, 'npm install ')
  const isDevelopment = (line: readonly string[]) => line[0] === '--save-dev'

  return { dependencies: lines.filter((line) => !isDevelopment(line)).flatMap((line) => line.filter((name) => name !== '--save-exact')), devDependencies: lines.filter(isDevelopment).flatMap((line) => line.slice(1)) }
}

/** The arguments a README gives `node` to run `file`. */
export function readmeNodeArguments(readme: string, file: string): readonly string[] {
  const [found, ...others] = shellLines(readme, 'node ').filter((line) => line.at(-1) === file)
  check(found !== undefined && others.length === 0, `The README does not say once how to run ${file}.`)

  return found
}

/** One change this script makes to a README's file. `find` must be in the file once. */
export type Substitution = { readonly file: string; readonly why: string; readonly find: string; readonly replace: string }

export function substitute(files: AppFiles, substitutions: readonly Substitution[]): AppFiles {
  return substitutions.reduce<AppFiles>((changed, { file, why, find, replace }) => {
    const [before, after, ...others] = (changed[file] ?? '').split(find)
    check(before !== undefined && after !== undefined && others.length === 0, `Could not change ${file} (${why}): the README's block does not hold this once:\n${find}`)

    return { ...changed, [file]: `${before}${replace}${after}` }
  }, files)
}

/** A port this machine has free, in place of the README's. */
export function portSubstitution(port: number): Substitution {
  return { file: 'vite.config.ts', why: 'the API is on a free port', find: "'http://localhost:3000'", replace: `'http://localhost:${port}'` }
}

/** The two lines the README's table section adds. They are changes to files, so they are not blocks of their own. */
const SCHEMA_LINE = '"schema": "./src/server/db/schema.ts"'
const MIGRATIONS_LINE = "migrationsFolder: fileURLToPath(new URL('./db/migrations', import.meta.url)),"

/** The changes the README's table section asks for. Fails when the section no longer gives them. */
export function tableSubstitutions(section: string): readonly Substitution[] {
  for (const line of [SCHEMA_LINE, MIGRATIONS_LINE]) {
    check(section.includes(line), `The README's "${TABLE_HEADING}" section does not hold: ${line}`)
  }

  const instance = 'src/server/instance.ts'

  return [
    { file: 'package.json', why: 'the schema', find: '"instance": "./src/server/instance.ts"', replace: `"instance": "./src/server/instance.ts",\n    ${SCHEMA_LINE}` },
    { file: instance, why: 'the import for the migrations folder', find: 'import { PERSON_TYPE', replace: "import { fileURLToPath } from 'node:url'\nimport { PERSON_TYPE" },
    { file: instance, why: 'the migrations folder', find: "    landingSection: 'vendors',\n  },\n", replace: `    landingSection: 'vendors',\n  },\n  ${MIGRATIONS_LINE}\n` },
  ]
}

/** The line the README's extension section adds to the instance. */
const EXTENSIONS_LINE = 'extensions: [rotaExtension],'

/** The changes the README's extension section asks for, after the table section's. Fails when the section no longer gives them. */
export function extensionSubstitutions(section: string): readonly Substitution[] {
  check(section.includes(EXTENSIONS_LINE), `The README's "${EXTENSION_HEADING}" section does not hold: ${EXTENSIONS_LINE}`)
  const instance = 'src/server/instance.ts'

  return [
    {
      file: instance,
      why: 'the import of the extension',
      find: "import type { ServerInstance } from '@velvet-tiger/lumen-server'\n",
      replace: "import type { ServerInstance } from '@velvet-tiger/lumen-server'\nimport { rotaExtension } from './rotaExtension.ts'\n",
    },
    { file: instance, why: 'the extension', find: `  ${MIGRATIONS_LINE}\n`, replace: `  ${MIGRATIONS_LINE}\n  ${EXTENSIONS_LINE}\n` },
  ]
}

/** The two lines the README's provider section adds to the instance. */
const PROVIDERS_LINE = 'externalRefProviders: [deskProvider(deskSettings)],'
const POINTING_TYPE = "{ ...VENDOR_TYPE, externalRefs: [{ provider: 'acme_desk', objectType: 'ticket', label: 'Desk ticket' }] }"

/** The changes the README's provider section asks for, after the extension section's. Fails when the section no longer gives them. */
export function providerSubstitutions(section: string): readonly Substitution[] {
  for (const line of [PROVIDERS_LINE, POINTING_TYPE]) {
    check(section.includes(line), `The README's "${PROVIDER_HEADING}" section does not hold: ${line}`)
  }

  const instance = 'src/server/instance.ts'

  return [
    {
      file: instance,
      why: 'the imports of the provider and its settings',
      find: "import { rotaExtension } from './rotaExtension.ts'\n",
      replace: "import { deskProvider } from './deskProvider.ts'\nimport { deskSettings } from './deskSettings.ts'\nimport { rotaExtension } from './rotaExtension.ts'\n",
    },
    { file: instance, why: 'the provider', find: `  ${EXTENSIONS_LINE}\n`, replace: `  ${EXTENSIONS_LINE}\n  ${PROVIDERS_LINE}\n` },
    { file: instance, why: 'the type that points at a ticket', find: '[PERSON_TYPE, VENDOR_TYPE]', replace: `[PERSON_TYPE, ${POINTING_TYPE}]` },
  ]
}

const SCREEN_SECTION = "{ slug: 'rota', label: 'Rota', icon: 'list-checks', shows: { kind: 'screen', screen: 'rota' } },"
const SCREENS_LINE = 'screens: { rota: RotaScreen },'
const PANELS_LINE = 'panels: { rota: RotaPanel },'
const LAID_OUT_PERSON = '{ ...PERSON_TYPE, layout: PERSON_LAYOUT }'

/** The changes the web README's screen and panel sections ask for, after all of the server README's. Fails when a section no longer gives them. */
export function componentSubstitutions({ screen, panel }: { readonly screen: string; readonly panel: string }): readonly Substitution[] {
  for (const [section, line] of [[screen, SCREEN_SECTION], [screen, SCREENS_LINE], [panel, PANELS_LINE], [panel, LAID_OUT_PERSON]] as const) {
    check(section.includes(line), `The web README does not hold: ${line}`)
  }

  const instance = 'src/server/instance.ts'
  const main = 'src/web/main.tsx'

  return [
    { file: instance, why: 'the section of the screen', find: "      { slug: 'settings',", replace: `      ${SCREEN_SECTION}\n      { slug: 'settings',` },
    { file: instance, why: 'the import of the layout', find: "import { rotaExtension } from './rotaExtension.ts'\n", replace: "import { PERSON_LAYOUT } from './personLayout.ts'\nimport { rotaExtension } from './rotaExtension.ts'\n" },
    { file: instance, why: 'the layout', find: 'PERSON_TYPE, {', replace: `${LAID_OUT_PERSON}, {` },
    { file: main, why: 'the imports of the screen and the panel', find: "import './styles.css'\n", replace: "import { RotaPanel } from '../screens/RotaPanel.tsx'\nimport { RotaScreen } from '../screens/RotaScreen.tsx'\nimport './styles.css'\n" },
    { file: main, why: 'the screen and the panel', find: 'mountLumen({\n', replace: `mountLumen({\n  ${SCREENS_LINE}\n  ${PANELS_LINE}\n` },
  ]
}

/** A record type of the app's own, which the READMEs leave to the customisation guide. */
export const VEHICLE_SUBSTITUTIONS: readonly Substitution[] = [
  {
    file: 'src/server/instance.ts',
    why: 'the import of the app’s own type',
    find: "import type { ServerInstance } from '@velvet-tiger/lumen-server'\n",
    replace: "import type { ServerInstance } from '@velvet-tiger/lumen-server'\nimport { VEHICLE_TYPE } from './vehicleType.ts'\n",
  },
  { file: 'src/server/instance.ts', why: 'the app’s own type', find: 'recordTypes: [PERSON_TYPE, ', replace: 'recordTypes: [VEHICLE_TYPE, PERSON_TYPE, ' },
  {
    file: 'src/server/instance.ts',
    why: 'the section of the app’s own type',
    find: "      { slug: 'settings',",
    replace: "      { slug: 'vehicles', label: 'Vehicles', icon: 'folder-kanban', shows: { kind: 'records', recordType: 'vehicle' } },\n      { slug: 'settings',",
  },
]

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

/** What an adopter's test would do, with no test runner installed. */
const MIGRATIONS_CHECK = `import { migrateScratchDatabase } from '@velvet-tiger/lumen-server/testing'
import { instance } from './instance.ts'

const { declared, applied } = await migrateScratchDatabase(instance)

if (declared.length !== 1 || applied.length !== 1) {
  throw new Error(\`Expected one migration, declared and applied. Got \${declared.length} and \${applied.length}.\`)
}
`

const BRAND_TYPES = `import type { Brand } from '@velvet-tiger/lumen-web'

// Fails the typecheck if the package's types arrive as \`any\`.
// @ts-expect-error a brand's name is text
export const nameIsText: Brand['name'] = 1
`

const APP_CLASSES = `export function AppClasses() {
  return <p className="${APP_ONLY_CLASS} ${APP_THEME_CLASS}">Classes</p>
}
`

/** Files no README gives: they test the packages, or stand in for the app's own code. */
export const EXTRA_FILES: AppFiles = {
  'src/server/vehicleType.ts': VEHICLE,
  'src/server/checkMigrations.ts': MIGRATIONS_CHECK,
  'src/web/brandTypes.ts': BRAND_TYPES,
  'src/screens/AppClasses.tsx': APP_CLASSES,
}

/** The README's package.json with what its `npm install` lines would add, at the given versions. */
export function withInstalls(manifest: string, { dependencies, devDependencies }: Installs, versionOf: (name: string) => readonly [string, string]): string {
  const parsed: Readonly<Record<string, unknown>> = JSON.parse(manifest)
  const versions = (names: readonly string[]) => Object.fromEntries(names.map(versionOf))

  return `${JSON.stringify({ ...parsed, dependencies: versions(dependencies), devDependencies: versions(devDependencies) }, null, 2)}\n`
}

export function environmentFile(environment: Readonly<Record<string, string>>): string {
  return Object.entries(environment)
    .map(([name, value]) => `${name}="${value}"\n`)
    .join('')
}
