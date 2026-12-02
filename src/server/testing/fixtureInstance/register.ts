import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { fixtureInstancePath } from './redirect.ts'

/**
 * Loaded with `node --import` by tests that spawn a command, such as
 * `make seed`, so the child process reads the fixture instance as the test
 * process does. See `redirect.ts`.
 */
registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)

    if (!resolved.url.startsWith('file:')) {
      return resolved
    }

    const importer = context.parentURL?.startsWith('file:') === true ? fileURLToPath(context.parentURL) : undefined
    const fixture = fixtureInstancePath(fileURLToPath(resolved.url), importer)

    return fixture === undefined ? resolved : { ...resolved, url: pathToFileURL(fixture).href }
  },
})
