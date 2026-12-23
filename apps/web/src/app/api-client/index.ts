// WEB-02 api-client (specs/19 "## WEB-02"): the public interface of the typed client for the
// domain API `/api/v1`. Every other unit of apps/web calls the domain API through `api` (or
// `request` for a path the contract does not type yet); none calls `fetch` for it.
export { IDEMPOTENCY_HEADER, newIdempotencyKey } from "./idempotency";
export { ABORTED_CODE, isProblem, NETWORK_CODE, ProblemError } from "./problem";
export {
  api,
  apiUrl,
  type ApiResponse,
  type CallOptions,
  configureApiClient,
  type Method,
  NOT_MODIFIED,
  type NotModifiedResponse,
  type PathsWith,
  request,
  type RequestBody,
  type RequestOptions,
  type SuccessBody,
  type WriteOptions,
} from "./request";
export {
  onSessionExpired,
  onStepUpRequired,
  type SessionExpiredHandler,
  type StepUpHandler,
} from "./step-up";
