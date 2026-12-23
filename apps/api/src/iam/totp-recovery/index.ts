/**
 * IAM-08 totp-recovery: public interface (specs/16 "## IAM-08"): `enrolTotp`, `verifyTotp`,
 * `removeTotp`, `regenerateRecoveryCodes`, `verifyRecoveryCode`, `proveTotp` for IAM-09, the
 * enrolled factors of `/me`, the routes and the AP-20 purger.
 */
export { totpEnrolmentsPurger } from "./purger.js";
export { secondFactorRoutes } from "./routes.js";
export { createSecondFactors } from "./service.js";
export type { Factors, FactorsDeps, Proof, SecondFactors, TotpVerified } from "./service.js";
export { TOTP_STEP_SECONDS, totpCode, totpCounter } from "./totp.js";
