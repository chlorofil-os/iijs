/**
 * IAM-05 challenges: public interface (specs/16 "## IAM-05"). Every out-of-band proof, a code or
 * a link, with one lifecycle on `iam.challenges`: `requestOtp`, `verifyOtp`, `requestMagicLink`,
 * `confirmMagicLink`, `issueInvite`, `acceptInvite`, the routes and the AP-20 purger.
 */
export { ChallengeError, ChallengeInputError } from "./common.js";
export type { ChallengeErrorCode, ChallengesDeps, DeliveryMethod, OtpChannel, Purpose, RequestInfo, SessionRef, SignedIn } from "./common.js";
export { InviteNotPossibleError } from "./invite.js";
export type { ChallengeRef, OtpRequest, OtpVerification, VerifiedChallenge } from "./otp.js";
export { challengesPurger } from "./purger.js";
export { MAGIC_COOKIE, challengeJson, challengeRoutes, serveChallenge } from "./routes.js";
export { createChallenges } from "./service.js";
export type { Challenges } from "./service.js";
