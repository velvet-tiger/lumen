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

    const fixture = fixtureInstancePath(fileURLToPath(resolved.url))

    return fixture === undefined ? resolved : { ...resolved, url: pathToFileURL(fixture).href }
  },
})
