import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'

/**
 * Stands in for npm, for the packages of this repository. It serves each
 * tarball as npm would, so an install that names a package finds the one that
 * was just packed, and never one already published. `verify-packages.ts` starts
 * it, and points only the packages' scope here.
 *
 * Arguments: the port, then each package's package.json and its tarball.
 */

const [port, ...paths] = process.argv.slice(2)

if (port === undefined || paths.length === 0 || paths.length % 2 !== 0) {
  throw new Error('Give the port, then a package.json and a tarball for each package.')
}

/** What to answer, by path. */
const answers = new Map<string, Buffer | string>()

for (let index = 0; index < paths.length; index += 2) {
  const [manifestPath = '', tarballPath = ''] = paths.slice(index, index + 2)
  const manifest: { readonly name: string; readonly version: string } = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const tarball = readFileSync(tarballPath)
  const tarballAddress = `/${manifest.name}/-/tarball.tgz`

  answers.set(tarballAddress, tarball)
  answers.set(
    `/${manifest.name}`,
    JSON.stringify({
      name: manifest.name,
      'dist-tags': { latest: manifest.version },
      versions: {
        [manifest.version]: { ...manifest, dist: { tarball: `http://127.0.0.1:${port}${tarballAddress}`, integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}` } },
      },
    }),
  )
}

createServer((request, response) => {
  const answer = answers.get(decodeURIComponent(request.url ?? ''))

  if (answer === undefined) {
    response.writeHead(404).end('{}')
  } else {
    response.setHeader('content-type', typeof answer === 'string' ? 'application/json' : 'application/octet-stream').end(answer)
  }
}).listen(Number(port), '127.0.0.1')
