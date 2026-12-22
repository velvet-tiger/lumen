import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'

/**
 * Stands in for npm, for one package that is not published yet. It serves the
 * tarball as npm would, so an install that names the package by version finds
 * it. `verify-packages.ts` starts it, and points only the package's scope here.
 *
 * Arguments: the port, the package's package.json and its tarball.
 */

const [port, manifestPath, tarballPath] = process.argv.slice(2)

if (port === undefined || manifestPath === undefined || tarballPath === undefined) {
  throw new Error('Give the port, the package.json and the tarball.')
}

const manifest: { readonly name: string; readonly version: string } = JSON.parse(readFileSync(manifestPath, 'utf8'))
const tarball = readFileSync(tarballPath)
const packument = JSON.stringify({
  name: manifest.name,
  'dist-tags': { latest: manifest.version },
  versions: {
    [manifest.version]: { ...manifest, dist: { tarball: `http://127.0.0.1:${port}/tarball.tgz`, integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}` } },
  },
})

createServer((request, response) => {
  const path = decodeURIComponent(request.url ?? '')

  if (path === '/tarball.tgz') {
    response.end(tarball)
  } else if (path === `/${manifest.name}`) {
    response.setHeader('content-type', 'application/json').end(packument)
  } else {
    response.writeHead(404).end('{}')
  }
}).listen(Number(port), '127.0.0.1')
