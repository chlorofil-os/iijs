/** IAM-07 sign-in with an account of another provider: the public interface of the unit. */
export { createProviderClient, google, microsoft } from "./providers.js";
export type { FetchLike, IdClaims, OAuthRules, ProviderAdapter } from "./providers.js";
export { oauthRoutes } from "./routes.js";
export { createOAuth } from "./service.js";
export type { ConfiguredProvider, OAuth, OAuthDeps } from "./service.js";
