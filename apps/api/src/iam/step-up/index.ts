/**
 * IAM-09 step-up: public interface (specs/16 "## IAM-09"): the action registry, the guard of the
 * routes that need a recent second factor, and the routes that prove one.
 */
export { createStepUpGuard } from "./guard.js";
export { stepUpRoutes } from "./routes.js";
export { createStepUp } from "./service.js";
export type { StepUp, StepUpDeps, StepUpMethod, StepUpProof } from "./service.js";
