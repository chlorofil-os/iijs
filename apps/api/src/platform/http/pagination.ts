// AP-05 http, pagination (specs/16 "## AP-05", behaviour 4; doc 06 §1 "Pagination",
// "Filtering"): cursor pagination `?page[size]=25&page[after]=<cursor>` answered as
// `{data, meta{next, total?}}`, filters `?filter[field]=…` and `sort=-created_at`.
//
// Fastify's query parser keeps the bracket keys as they are written (`"page[size]"`), so the
// query schema of a list route names them literally:
//
//   query: z.strictObject({ ...pageShape, ...filterShape({ status: z.string() }), sort: sortParam(["created_at"]) })
//   handler: ({ query }) => { const page = pageOf(query); const { status } = filtersOf(query);
//                             … fetch page.limit rows after page.after …
//                             return paginate(rows, page, (row) => ({ created_at: …, id: row.id })); }
import { z } from "zod";
import type { ZodType } from "zod";

export interface Page<T> {
  data: T[];
  meta: { next: string | null; total?: number };
}

export const DEFAULT_PAGE_SIZE = 25;
// (confirm: the specs give the default page size only, not an upper bound)
export const MAX_PAGE_SIZE = 100;

/**
 * The position after which the next page starts: the sort key values of the last row, by
 * name. It reaches the client as an opaque string. It is not signed: it only moves the
 * starting point of a query whose rows are scoped by the route's access rule and RLS, and
 * the owning unit validates the values before it uses them (confirm: no signing).
 */
export type CursorValues = Readonly<Record<string, string | number | null>>;

const MAX_CURSOR_LENGTH = 1024;

function encodeCursor(values: CursorValues): string {
  return Buffer.from(JSON.stringify(values), "utf8").toString("base64url");
}

function decodeCursor(text: string): CursorValues | undefined {
  if (text.length === 0 || text.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(text)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const values: Record<string, string | number | null> = {};
  for (const [key, value] of Object.entries(parsed)) {
    const isScalar = value === null || typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
    if (!isScalar) return undefined;
    values[key] = value as string | number | null;
  }
  return values;
}

const pageSize = z
  .string()
  .regex(/^[0-9]{1,4}$/, "Expected a whole number")
  .transform((value) => Number(value))
  .refine((value) => value >= 1 && value <= MAX_PAGE_SIZE, `Expected a page size from 1 to ${MAX_PAGE_SIZE}`);

const pageAfter = z.string().transform((value, ctx): CursorValues => {
  const cursor = decodeCursor(value);
  if (cursor === undefined) {
    ctx.addIssue({ code: "custom", message: "Invalid cursor" });
    return z.NEVER;
  }
  return cursor;
});

/** The two paging keys, to spread into the strict query schema of a list route. */
export const pageShape = {
  "page[size]": pageSize.optional(),
  "page[after]": pageAfter.optional(),
};

export interface PageRequest {
  /** Rows per page. */
  size: number;
  /** Where the page starts; undefined for the first page. */
  after: CursorValues | undefined;
  /** How many rows to fetch: one more than `size`, which tells `paginate` whether a next page exists. */
  limit: number;
}

/** The page asked for by a query validated with `pageShape`. */
export function pageOf(query: { "page[size]"?: number | undefined; "page[after]"?: CursorValues | undefined }): PageRequest {
  const size = query["page[size]"] ?? DEFAULT_PAGE_SIZE;
  return { size, after: query["page[after]"], limit: size + 1 };
}

/**
 * The response of a list endpoint. `rows` are the up to `page.limit` rows fetched in sort
 * order; `cursorOf` gives the sort key values of a row; `total` is sent only when the
 * endpoint counts.
 */
export function paginate<T>(rows: readonly T[], page: PageRequest, cursorOf: (row: T) => CursorValues, total?: number): Page<T> {
  const data = rows.slice(0, page.size);
  const last = data.at(-1);
  const hasMore = rows.length > page.size && last !== undefined;
  const meta: Page<T>["meta"] = { next: hasMore ? encodeCursor(cursorOf(last)) : null };
  if (total !== undefined) meta.total = total;
  return { data, meta };
}

// --- Filtering and sorting ------------------------------------------------------------------

type FilterShape<S> = { [K in keyof S & string as `filter[${K}]`]: z.ZodOptional<S[K] & ZodType> };

/** `{ status: schema }` → `{ "filter[status]": schema.optional() }` for the query schema. */
export function filterShape<S extends Record<string, ZodType>>(shape: S): FilterShape<S> {
  const out: Record<string, ZodType> = {};
  for (const [field, schema] of Object.entries(shape)) out[`filter[${field}]`] = schema.optional();
  return out as FilterShape<S>;
}

type Filters<Q> = { [K in keyof Q & string as K extends `filter[${infer F}]` ? F : never]: Q[K] };

/** The filters of a validated query by field name: `{ "filter[status]": "x" }` → `{ status: "x" }`. */
export function filtersOf<Q extends object>(query: Q): Filters<Q> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(query)) {
    const match = /^filter\[(.+)\]$/.exec(key);
    if (match?.[1] !== undefined && value !== undefined) out[match[1]] = value;
  }
  return out as Filters<Q>;
}

export interface Sort<F extends string> {
  field: F;
  direction: "asc" | "desc";
}

/**
 * The `sort` query key: one of the fields the route allows, descending with a leading `-`
 * (`sort=-created_at`). (confirm: one field only; the specs show no multi-field sort)
 */
export function sortParam<const F extends string>(fields: readonly F[]) {
  return z
    .string()
    .transform((value, ctx): Sort<F> => {
      const isDescending = value.startsWith("-");
      const name = isDescending ? value.slice(1) : value;
      const field = fields.find((allowed) => allowed === name);
      if (field === undefined) {
        ctx.addIssue({ code: "custom", message: `Expected one of: ${fields.join(", ")} (prefix - for descending)` });
        return z.NEVER;
      }
      return { field, direction: isDescending ? "desc" : "asc" };
    })
    .optional();
}
