import { pathToFileURL } from 'node:url'

// @ts-expect-error jsdom ships no types, and nothing else here uses it
import { JSDOM } from 'jsdom'

/**
 * Runs an app's built page as a browser would, for `verify-packages.ts`:
 * `node verify-packages-page.ts <script file> <page address>`. Prints what the
 * page shows once it shows a button. A process of its own, because it turns
 * Node's globals into a browser's.
 *
 * With `<session> <text>` after those, it is a signed-in page: `/v1/session`
 * answers the session given as JSON, since only a sign-in with Google makes a
 * real one, and every other request goes to the server with the API key in
 * `VERIFY_API_KEY`. It then waits for the text and prints all the page shows.
 */

type PageElement = { readonly textContent: string; readonly querySelector: (selector: string) => PageElement | null }

type Page = {
  readonly window: Record<string, unknown> & { readonly document: PageElement; readonly close: () => void }
}

type PageConstructor = new (html: string, options: { readonly url: string; readonly pretendToBeVisual: boolean }) => Page

const RENDER_TIMEOUT_MS = 15_000

/** Node has its own of these, which are not the page's. */
const BROWSER_GLOBALS = ['navigator', 'Event', 'EventTarget', 'CustomEvent', 'localStorage', 'sessionStorage'] as const

const [script, address, session, expected] = process.argv.slice(2)
const apiKey = process.env.VERIFY_API_KEY

if (script === undefined || address === undefined) {
  throw new Error('Usage: node verify-packages-page.ts <script file> <page address>')
}

const Page: PageConstructor = JSDOM
const { window } = new Page(await (await fetch(address)).text(), { url: address, pretendToBeVisual: true })
const nodeFetch = globalThis.fetch

// A browser resolves a path against the page. Node's fetch needs the whole address.
window.fetch = (input: string, init?: RequestInit) => {
  const url = new URL(input, address)

  if (session === undefined) {
    return nodeFetch(url, init)
  }

  return url.pathname === '/v1/session'
    ? Promise.resolve(new Response(session, { headers: { 'content-type': 'application/json' } }))
    : nodeFetch(url, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${apiKey}` } })
}

for (const name of [...Object.getOwnPropertyNames(window).filter((key) => !(key in globalThis)), ...BROWSER_GLOBALS, 'fetch']) {
  Object.defineProperty(globalThis, name, { value: window[name], configurable: true, writable: true })
}

await import(pathToFileURL(script).href)

const page = window.document
const deadline = Date.now() + RENDER_TIMEOUT_MS

const isShown = () => (expected === undefined ? page.querySelector('#root button') !== null : page.querySelector('#root')?.textContent.includes(expected))

while (!isShown() && Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 50))
}

const root = page.querySelector('#root')
process.stdout.write(
  expected === undefined
    ? `${root?.querySelector('h1')?.textContent ?? 'no heading'}\n${root?.querySelector('button')?.textContent ?? 'no button'}\n`
    : `${root?.querySelector('h1')?.textContent ?? 'no heading'}\n${root?.textContent ?? ''}\n`,
)
window.close()
process.exit(0)
