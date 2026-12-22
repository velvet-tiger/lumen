import { n as buildSignedOAuthQuery, t as PACKAGE_VERSION } from "./version-Cgkk755L.mjs";
import { deviceAuthorizationClient } from "better-auth/client/plugins";
// src/client.ts
const oauthProviderClient = () => {
	return {
		id: "oauth-provider-client",
		version: PACKAGE_VERSION,
		fetchPlugins: [{
			id: "oauth-provider-signin",
			name: "oauth-provider-signin",
			description: "Adds the current page query to oauth requests",
			hooks: { async onRequest(ctx) {
				if (ctx.method === "GET" || ctx.method === "DELETE") return;
				if (typeof window === "undefined") return;
				const oauthQuery = buildSignedOAuthQuery(window.location?.search);
				if (!oauthQuery) return;
				const isParams = ctx.body instanceof URLSearchParams;
				if (ctx.body && typeof ctx.body !== "string" && !isParams) return;
				const mediaType = ctx.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
				if (isParams || mediaType === "application/x-www-form-urlencoded") {
					const params = new URLSearchParams(ctx.body);
					if (params.get("oauth_query")) return;
					params.set("oauth_query", oauthQuery);
					ctx.body = isParams ? params : params.toString();
					return;
				}
				if (mediaType && mediaType !== "application/json") return;
				const body = await new Response(ctx.body ?? "{}").json().catch(() => null);
				if (typeof body !== "object" || body === null) return;
				if (Array.isArray(body)) return;
				if ("oauth_query" in body && body.oauth_query) return;
				if (!mediaType) ctx.headers.set("content-type", "application/json");
				ctx.body = JSON.stringify({
					...body,
					oauth_query: oauthQuery
				});
			} }
		}],
		$InferServerPlugin: {}
	};
};
/** Client plugin for {@link oauthDeviceAuthorization}. */
const oauthDeviceAuthorizationClient = () => {
	return {
		...deviceAuthorizationClient(),
		$InferServerPlugin: {}
	};
};
export { oauthDeviceAuthorizationClient, oauthProviderClient };
