import { isBuiltin } from 'node:module'

import { parseSync } from 'vite'

/**
 * What a file imports. For the guard on this repository's source and the check
 * on the packed packages, so both read an import the same way. It needs Vite,
 * so nothing an adopter installs may load it.
 */

/** What a file imports, as the parser reads it, so text inside a comment or a string is not mistaken for an import. */
export function importedModules(file: string, source: string): readonly string[] {
  if (file.endsWith('.css')) {
    return [...source.matchAll(/@import\s+(?:url\(\s*)?['"]?([^'")\s;]+)/gu)].map((match) => match[1] ?? '')
  }

  if (!/\.[jt]sx?$/u.test(file)) {
    return []
  }

  // The compiler writes a type it inferred as `import("name").Type`, which the parser does not list.
  const inferredTypes = file.endsWith('.d.ts') ? [...source.matchAll(/\bimport\("([^"]+)"\)/gu)].map((match) => match[1] ?? '') : []
  const { module, errors } = parseSync(file, source)

  if (errors.length > 0) {
    throw new Error(`Could not parse ${file}: ${errors.map((error) => error.message).join(', ')}`)
  }

  return [
    ...inferredTypes,
    ...module.staticImports.map((entry) => entry.moduleRequest.value),
    ...module.staticExports.flatMap((statement) => statement.entries.flatMap((entry) => (entry.moduleRequest === null ? [] : [entry.moduleRequest.value]))),
    ...module.dynamicImports.flatMap((entry) => /^(['"`])([^'"`$]+)\1$/u.exec(source.slice(entry.moduleRequest.start, entry.moduleRequest.end))?.[2] ?? []),
  ]
}

/** `better-auth/api` is in the package `better-auth`, and `@scope/name/path` in `@scope/name`. */
function packageOf(specifier: string): string {
  return specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/')
}

export type ImportedPackage = {
  /** What the file writes, such as `better-auth/api`. */
  readonly specifier: string
  /** The package that holds it, such as `better-auth`. */
  readonly name: string
}

/** The packages a file imports: neither its own files nor Node's modules. */
export function importedPackages(file: string, source: string): readonly ImportedPackage[] {
  return importedModules(file, source)
    .filter((specifier) => !/^[./#]/u.test(specifier) && !isBuiltin(specifier))
    .map((specifier) => ({ specifier, name: packageOf(specifier) }))
}
