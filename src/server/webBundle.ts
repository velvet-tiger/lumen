import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

import { serveStatic } from '@hono/node-server/serve-static'
import type { Hono } from 'hono'

/**
 * Serves the built UI from the same origin as the API.
 *
 * In development Vite serves the pages and proxies the API, so this is not
 * used. In production the service serves both, which keeps one origin and
 * means the UI has no endpoints of its own.
 */

/**
 * Path prefixes that belong to the API, not the UI. An unmatched request under
 * one answers a JSON 404 rather than the app shell, so a client probing for an
 * endpoint gets a clear "not found" instead of an HTML page with a 200.
 */
export const API_PREFIXES: readonly string[] = ['/v1', '/mcp', '/healthz', '/.well-known', '/oauth']

/** The bundle directory is not a path Lumen can serve, or does not hold a build. Thrown at boot, never per request. */
export class WebBundleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WebBundleError'
  }
}

function isApiPath(path: string): boolean {
  return API_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
}

/**
 * Refuses a relative directory. It would follow the folder the process was
 * started in, which could hold an app's source and settings.
 */
export function checkWebDirectory(directory: string): string {
  if (typeof directory !== 'string' || !isAbsolute(directory)) {
    throw new WebBundleError('webDirectory is invalid: it must be an absolute path.')
  }

  return directory
}

/**
 * True when a segment of the path starts with a dot, percent-encoded or not.
 * A build holds no such file, so one that is there, such as `.env`, was never
 * meant to be served.
 */
function hasDotSegment(path: string): boolean {
  return decodeSegments(path).some((segment) => segment.startsWith('.'))
}

function decodeSegments(path: string): readonly string[] {
  return path.split('/').flatMap((segment) => {
    try {
      return decodeURIComponent(segment).split(/[/\\]/u)
    } catch (error: unknown) {
      // Malformed encoding names no file, so the raw segment is all there is to check.
      if (error instanceof URIError) {
        return [segment]
      }

      throw error
    }
  })
}

/** Reads `index.html` once at boot, so a missing build fails loudly at start-up. */
function readIndexHtml(directory: string): string {
  const indexPath = join(directory, 'index.html')

  if (!existsSync(indexPath)) {
    throw new WebBundleError(`No UI build at ${indexPath}. Run \`make build\` first.`)
  }

  return readFileSync(indexPath, 'utf8')
}

/** Adds static files and the single-page-app fallback. Call after every API route is registered. */
export function serveWebBundle(app: Hono, directory: string): void {
  const indexHtml = readIndexHtml(directory)

  app.notFound((c) => {
    if (c.req.method === 'GET' && !isApiPath(c.req.path) && !hasDotSegment(c.req.path)) {
      // No page may be framed by another site. The consent page (VEL-550)
      // above all: a framed Allow button could be clicked by trickery.
      c.header('X-Frame-Options', 'DENY')
      c.header('Content-Security-Policy', "frame-ancestors 'none'")
      return c.html(indexHtml)
    }

    return c.json({ error: 'not_found' }, 404)
  })

  app.use('*', async (c, next) => {
    if (isApiPath(c.req.path) || hasDotSegment(c.req.path)) {
      return next()
    }

    return serveStatic({ root: directory })(c, next)
  })
}
