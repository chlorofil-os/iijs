// IAM-04 sessions: public interface (specs/16 "## IAM-04"). One revocation point and device list
// for cookie and bearer sessions: `issueSession`, `revokeSession`, `revokeAllForUser`,
// `raiseAuthLevel`, `markStepUp` (createSessions), `authenticateRequest`, the lookups that are no
// user activity (`sessionWithoutActivity`, `principalOfSession`, for WS-03) and the CSRF verifier
// (createAuthenticator), `rotateRefresh` (createRefresh); routes `POST /auth/refresh`,
// `POST /auth/logout`, `GET /auth/sessions`, `DELETE /auth/sessions/{id}`; the declared port
// `PrincipalEnricher`; the `iam.sessions` purger; handlers of `UserDisabled`, `UserAnonymised`,
// `PartnerStatusChanged`.
export { CSRF_COOKIE, DEVICE_COOKIE, SESSION_COOKIE, clearedSessionCookies, hostCookie, parseCookies } from "./cookies.js";
export { createAuthenticator } from "./hook.js";
export type { Authenticator, AuthenticatorDeps, PrincipalEnricher, SessionContext } from "./hook.js";
export { sessionsPurger, subscribeSessionHandlers } from "./lifecycle.js";
export { RefreshInvalidError, RefreshReuseError, createRefresh } from "./refresh.js";
export type { RefreshDeps, RotatedTokens } from "./refresh.js";
export { deviceInfoOf, sessionResponse } from "./respond.js";
export { sessionRoutes } from "./routes.js";
export type { SessionRoutesDeps } from "./routes.js";
export { ACCESS_TOKEN_SECONDS, AUTH_METHODS, REFRESH_TOKEN_SECONDS, SessionExpiredError, createSessions, levelOf } from "./sessions.js";
export type { AuthMethod, DeviceInfo, IssueOptions, IssuedSession, RevokeReason, SessionKind, Sessions, SessionsDeps } from "./sessions.js";
