// WEB-02 api-client types drift check (specs/19 "## WEB-02" Tests: "types drift check fails when
// DT-01 changes shape"). Nothing here runs: the web typecheck (`tsc --noEmit`, in `npm run check`)
// is the test. `api` takes its paths, parameters, bodies and answers from the contract types of
// DT-01, so when the contract changes the shape of an operation used here, an assertion below
// stops compiling, and so does every caller of that operation.
import type { paths, QuoteCreateRequest, QuoteResponse, TariffBundle } from "@calc-v2/domain-types";
import { api, type ApiResponse, type NotModifiedResponse, type PathsWith, type RequestBody, type SuccessBody } from "./index";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Expect<T extends true> = T;
type Op<P extends keyof paths, M extends "get" | "post" | "put" | "patch" | "delete"> = NonNullable<paths[P][M]>;

// Answers and bodies are the contract's schemas, nothing looser.
export type ReadQuoteAnswer = Expect<Equal<SuccessBody<Op<"/quotes/{id}", "get">>, QuoteResponse>>;
export type SaveQuoteBody = Expect<Equal<RequestBody<Op<"/quotes", "post">>, QuoteCreateRequest>>;
export type SaveQuoteAnswer = Expect<Equal<SuccessBody<Op<"/quotes", "post">>, QuoteResponse>>;
export type HideQuoteAnswer = Expect<Equal<SuccessBody<Op<"/quotes/{id}", "delete">>, undefined>>;
export type BundleAnswer = Expect<Equal<SuccessBody<Op<"/tariff/bundle", "get">>, TariffBundle>>;

// A method is offered only on the paths the contract gives it.
export type QuotesHasPost = Expect<Equal<Extract<"/quotes", PathsWith<"post">>, "/quotes">>;
export type QuoteIdHasNoPost = Expect<Equal<Extract<"/quotes/{id}", PathsWith<"post">>, never>>;

/** Compile-only: never called. Each `@ts-expect-error` line must stay an error. */
export function typedCalls(body: QuoteCreateRequest): void {
  const read: Promise<ApiResponse<QuoteResponse>> = api.get("/quotes/{id}", { params: { id: "q1" } });
  const saved: Promise<ApiResponse<QuoteResponse>> = api.post("/quotes", body, { idempotent: true });
  const bundle: Promise<ApiResponse<TariffBundle> | NotModifiedResponse> = api.getIfChanged("/tariff/bundle", '"v1"', {
    query: { on: "2026-12-23" },
  });
  void read;
  void saved;
  void bundle;

  // @ts-expect-error a path the contract does not have
  void api.get("/quote/{id}", { params: { id: "q1" } });
  // @ts-expect-error the path parameter is required
  void api.get("/quotes/{id}");
  // @ts-expect-error a path parameter of another name
  void api.get("/quotes/{id}", { params: { quote: "q1" } });
  // @ts-expect-error no POST on /quotes/{id}
  void api.post("/quotes/{id}", body);
  // @ts-expect-error the body is the contract's QuoteCreateRequest
  void api.post("/quotes", { not_a_field: 1 });
}
