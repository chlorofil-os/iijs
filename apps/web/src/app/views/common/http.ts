// Shared by the first-party views of WEB-06, WEB-09 and WEB-10: calls to domain API paths the
// contract (contract-domain/openapi.yaml, DT-01) does not type yet. They go through WEB-02's
// `request`, the one place that calls `fetch` for `/api/v1`, and reject only with a ProblemError.
// The response shapes beside each caller follow doc 06 and doc 05 column names until the contract
// types them *(confirm: replace with DT-01 aliases when the operations are added to the contract)*.
import { type Method, request, type RequestOptions } from "../../api-client";

/** One page of a list (doc 06 §1 pagination). */
export interface Page<T> {
  readonly data: readonly T[];
  readonly meta?: { readonly next?: string | null; readonly total?: number };
}

/** The body of a successful answer (`undefined` for `204`). */
export async function call<T>(method: Method, path: string, opts: RequestOptions = {}): Promise<T> {
  const response = await request<T>(method, path, opts);
  return response.data as T;
}

/** GET `path` with query parameters. */
export function getJson<T>(path: string, query?: RequestOptions["query"], signal?: AbortSignal): Promise<T> {
  return call<T>("GET", path, {
    ...(query === undefined ? {} : { query }),
    ...(signal === undefined ? {} : { signal }),
  });
}

/** The rows of a list answer: a page `{data}` or a bare array. */
export function rowsOf<T>(answer: Page<T> | readonly T[] | undefined): readonly T[] {
  if (answer === undefined) return [];
  return Array.isArray(answer) ? answer : (answer as Page<T>).data;
}

/** A query value of `page[after]` style keys; doc 06 §1 names them with brackets. */
export function pageQuery(size: number, after?: string): Record<string, string | number | undefined> {
  return { "page[size]": size, "page[after]": after };
}
