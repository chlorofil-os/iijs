// AP-05 http: public interface (specs/16 "## AP-05"). The HTTP kernel every route uses, so the
// conventions of doc 06 §1 are implemented once. Other units import from here only.
//
// LLD names: `createApp()`, `route(def)`, `problem(code, …)`, `paginate()`, `etag()`, the
// `requireCsrf` hook.
export { API_PREFIX, createApp, route } from "./app.js";
export type {
  AccessRule,
  App,
  CreateAppOptions,
  Handler,
  Method,
  RequestContext,
  Route,
  RouteDef,
  RouteGuards,
  RouteHook,
  StepUpActionName,
} from "./app.js";
export { CSRF_HEADER, requireCsrf } from "./csrf.js";
export type { CsrfOutcome, CsrfVerifier } from "./csrf.js";
export {
  JSON_BODY_LIMIT_BYTES,
  REQUEST_ID_HEADER,
  UPLOAD_LIMIT_BYTES,
  deprecated,
  etag,
  etagOf,
  requestIdOf,
  securityHeaders,
} from "./headers.js";
export { IDEMPOTENCY_KEY_HEADER, readIdempotencyKey } from "./idempotency.js";
export { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, filterShape, filtersOf, pageOf, pageShape, paginate, sortParam } from "./pagination.js";
export type { CursorValues, Page, PageRequest, Sort } from "./pagination.js";
export { PROBLEM_CONTENT_TYPE, ProblemError, asProblemError, isUnstorableText, problem, toProblem } from "./problem.js";
export type { KnownProblemCode, Problem, ProblemInit } from "./problem.js";
export { allowList, formatInstant, instant, isoDate, money, validationProblem } from "./validation.js";
