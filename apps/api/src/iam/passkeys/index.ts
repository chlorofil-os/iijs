/** IAM-06 passkeys: the public interface of the unit. */
export { countPasskeys, createPasskeys, passkeyChallengesPurger } from "./service.js";
export type { Assertion, Passkeys, PasskeysDeps, PasskeyProof } from "./service.js";
export { assertionBody, passkeyBindingOf, passkeyRoutes } from "./routes.js";
