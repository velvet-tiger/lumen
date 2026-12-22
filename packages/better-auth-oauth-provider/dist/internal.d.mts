import { a as validatePublicClientJwks, i as PublicClientJwksValidationResult } from "./oauth-Dn7W0le-.mjs";
import { H as Scope, V as SchemaClient, j as OAuthOptions, o as OAuthClient } from "./oauth-DVZXNLyX.mjs";
import { n as getLocalJwksSource } from "./index-BxXKWCcQ.mjs";
import { GenericEndpointContext } from "@better-auth/core";
export declare function isForbiddenCimdClientMetadataField(field: string): boolean;
interface OAuthClientRegistrationResult {
  client: SchemaClient<Scope[]>;
  clientSecret?: string;
  resources: string[];
  created: boolean;
}
interface RegisterClientMetadataDocumentInput {
  metadata: OAuthClient;
  clientId: string;
  clientDiscoveryId: string;
  existingClient?: SchemaClient<Scope[]>;
}
/**
 * First-party persistence seam for a validated Client ID Metadata Document.
 *
 * This operation owns both initial creation and atomic replacement. It never
 * generates a client secret, preserves operator-controlled flags on
 * replacement, and ensures server-default resource links in the same
 * transaction.
 *
 * @internal
 */
export declare function registerClientMetadataDocument(ctx: GenericEndpointContext, opts: OAuthOptions<Scope[]>, input: RegisterClientMetadataDocumentInput): Promise<OAuthClientRegistrationResult>;
export declare function isTransientNetworkError(error: unknown): boolean;
export declare function isLocalCapacityRefusal(error: unknown): boolean;
export declare function isTransientHttpStatus(status: number): boolean;
/**
 * Whether aborting `signal` ended a request the transport had already sent to
 * the host, which it reports with the code `ERR_CIMD_REQUEST_ABORTED`. An
 * unmarked abort may have ended a DNS lookup queued behind other hosts'
 * lookups, which any caller can cause, so it does not count.
 */
export declare function isTransientAbort(error: unknown, signal: AbortSignal): boolean;
export { type OAuthClientRegistrationResult, type PublicClientJwksValidationResult, type RegisterClientMetadataDocumentInput, getLocalJwksSource, validatePublicClientJwks };