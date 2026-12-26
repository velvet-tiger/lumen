import { IncomingMessage } from 'node:http'
import { isIP } from 'node:net'

import { findInvalidTrustedProxies, getIPFromHeader } from '@better-auth/core/utils/ip'

import type { Logger } from '../logger.ts'

/**
 * Works out a client's IP address, so that Better Auth reads one answer and
 * never a header the client wrote.
 *
 * Better Auth 1.7.28 reads only headers and cannot see which machine sent
 * them. So Lumen decides here, from the network connection and the settings,
 * and hands the answer over in `CLIENT_IP_HEADER_INTERNAL`.
 */

/** The one header Better Auth reads the client's address from. Lumen writes it, and removes any copy a client sent. */
export const CLIENT_IP_HEADER_INTERNAL = 'x-lumen-client-ip'

/** The header read when only TRUSTED_PROXIES is set. */
export const DEFAULT_CLIENT_IP_HEADER = 'x-forwarded-for'

/** Where a client's address comes from. Built from the environment by `clientIpSourceOf`. */
export type ClientIpSource =
  /** The network connection. Right when no proxy is in front. */
  | { readonly kind: 'connection' }
  /** A header, read only on a connection from one of `proxies` (addresses and CIDR ranges). Any other connection is the client itself. */
  | { readonly kind: 'trusted_proxies'; readonly header: string; readonly proxies: readonly string[] }
  /** A header, read on every connection. Safe only when clients cannot reach the server except through the proxy. */
  | { readonly kind: 'header'; readonly header: string }
  /** A proxy is in front and no setting describes it, so no address can be trusted. */
  | { readonly kind: 'unknown' }

/** The source the settings and the public address describe. Pure. */
export function clientIpSourceOf(settings: { readonly publicUrl: string; readonly header: string | null; readonly trustedProxies: readonly string[] }): ClientIpSource {
  const { publicUrl, header, trustedProxies } = settings

  if (trustedProxies.length > 0) {
    return { kind: 'trusted_proxies', header: header ?? DEFAULT_CLIENT_IP_HEADER, proxies: trustedProxies }
  }

  if (header !== null) {
    return { kind: 'header', header }
  }

  // Lumen's server speaks plain HTTP only, so an https address means
  // something in front of it handles TLS. The connection is then that proxy's.
  return new URL(publicUrl).protocol === 'https:' ? { kind: 'unknown' } : { kind: 'connection' }
}

/** The entries that are neither an IP address nor a CIDR range, by the rule Better Auth's parser applies. */
export function invalidTrustedProxies(entries: readonly string[]): readonly string[] {
  return findInvalidTrustedProxies([...entries])
}

/** The ranges with a prefix length of 0. They hold every address, so with one, a client could be taken for a proxy and choose its own address. */
export function boundlessTrustedProxies(entries: readonly string[]): readonly string[] {
  return entries.filter((entry) => /\/0+$/u.test(entry))
}

/** Reads one request's client address. Null when none can be trusted. */
export type ClientIpResolver = (connectionAddress: string | undefined, headers: Headers) => string | null

/** Without the zone a link-local socket address carries, such as `%en0`, which is not part of the address. */
function connectionIp(address: string | undefined): string | null {
  const ip = address?.split('%')[0] ?? ''

  return isIP(ip) === 0 ? null : ip
}

/**
 * Builds the resolver for a source. The resolver is pure.
 *
 * Behind a trusted proxy, a header that is missing or malformed gives null,
 * never the proxy's own address: that would count and record every client as
 * the proxy.
 */
export function createClientIpResolver(source: ClientIpSource): ClientIpResolver {
  switch (source.kind) {
    case 'unknown':
      return () => null
    case 'connection':
      return (address) => connectionIp(address)
    case 'header':
      return (_address, headers) => getIPFromHeader(headers.get(source.header) ?? '')
    case 'trusted_proxies': {
      const trustedProxies = [...source.proxies]

      return (address, headers) => {
        const peer = connectionIp(address)

        // Better Auth's parser gives null for a lone valid address only when
        // it is a trusted proxy. Asking it, rather than matching ranges here,
        // keeps one rule for the connection and the header. It also reads
        // `::ffff:10.0.0.1`, as a dual-stack socket reports it, as IPv4.
        if (peer === null || getIPFromHeader(peer, { trustedProxies }) !== null) {
          return peer
        }

        return getIPFromHeader(headers.get(source.header) ?? '', { trustedProxies })
      }
    }
  }
}

/** The request Better Auth gets: the same one, with the internal header holding `clientIp`, or absent when it is null. */
export function withClientIp(request: Request, clientIp: string | null): Request {
  const headers = new Headers(request.headers)
  headers.delete(CLIENT_IP_HEADER_INTERNAL)

  if (clientIp !== null) {
    headers.set(CLIENT_IP_HEADER_INTERNAL, clientIp)
  }

  return new Request(request, { headers })
}

/** The address of the connection a request came in on, from the bindings `@hono/node-server` passes. Undefined when there is none, as in `app.request`. */
export function connectionAddressOf(bindings: unknown): string | undefined {
  if (typeof bindings === 'object' && bindings !== null && 'incoming' in bindings && bindings.incoming instanceof IncomingMessage) {
    return bindings.incoming.socket.remoteAddress
  }

  return undefined
}

/** Warns at start-up when a proxy is in front and no setting describes it. */
export function warnOfUnknownClientIp(source: ClientIpSource, logger: Logger): void {
  if (source.kind === 'unknown') {
    logger.warn(
      'BETTER_AUTH_URL is https, so a proxy is in front of this server, but neither TRUSTED_PROXIES nor CLIENT_IP_HEADER is set. Lumen cannot tell clients apart, so they share one limit on each sign-in and OAuth path. One client can lock everyone out of sign-in, and stop connected MCP apps from getting tokens. Set one of them',
    )
  }
}
