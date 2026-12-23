// AP-05 http, validation (specs/16 "## AP-05", behaviours 2 and 5; S10; C-9, C-13):
// request schemas are Zod allow-lists run inside Fastify's validation step, and the same
// schemas are converted to JSON Schema for the OpenAPI document of `@fastify/swagger`.
// A field the schema does not name is rejected, never dropped silently.
//
// (confirm: the LLD names both "Zod at the edge" and "Fastify JSON-schema validation". Here
// Fastify's validator compiler runs the Zod schema, so there is one validation, and the JSON
// Schema is generated from Zod for OpenAPI only. Running Ajv on the generated schema as well
// would coerce types and drop unknown fields before Zod sees them.)
import { z } from "zod";
import type { ZodType } from "zod";
import { ProblemError } from "./problem.js";

type Def = Record<string, unknown> & { type: string };
type Cloneable = ZodType & { clone(def: Def): ZodType };

function defOf(schema: ZodType): Def {
  return (schema as unknown as { _zod: { def: Def } })._zod.def;
}

/** Wrappers whose one child is `innerType` (Zod 4 def types). */
const WRAPPERS = new Set(["optional", "nullable", "default", "prefault", "nonoptional", "readonly", "catch", "success"]);

function strictDeep(schema: ZodType, seen: Set<ZodType>): ZodType {
  // A schema that refers back to itself (getter shapes): the back-reference stays the
  // original schema, in Zod's strip mode. z.lazy is not walked either. (confirm: no request
  // schema is recursive today)
  if (seen.has(schema)) return schema;
  seen.add(schema);
  const def = defOf(schema);
  const walk = (child: unknown): ZodType => strictDeep(child as ZodType, seen);
  // The def is copied with its property descriptors, not spread: some members are getters
  // (the value of `.default([])` is a fresh copy on each read) and must stay getters.
  const rebuilt = (changes: Record<string, unknown>): ZodType => {
    const descriptors = Object.getOwnPropertyDescriptors(def);
    for (const [key, value] of Object.entries(changes)) {
      descriptors[key] = { value, writable: true, enumerable: true, configurable: true };
    }
    return (schema as Cloneable).clone(Object.defineProperties({}, descriptors) as Def);
  };
  try {
    switch (def.type) {
      case "object": {
        const shape = Object.fromEntries(Object.entries(def.shape as Record<string, unknown>).map(([key, child]) => [key, walk(child)]));
        // Only Zod's default (strip, no catchall) becomes strict: an object declared loose or
        // with its own catchall keeps it, as the route author chose it.
        return rebuilt(def.catchall === undefined ? { shape, catchall: z.never() } : { shape });
      }
      case "array":
        return rebuilt({ element: walk(def.element) });
      case "union":
        return rebuilt({ options: (def.options as unknown[]).map(walk) });
      case "record":
        return rebuilt({ valueType: walk(def.valueType) });
      case "tuple":
        return rebuilt({ items: (def.items as unknown[]).map(walk), ...(def.rest == null ? {} : { rest: walk(def.rest) }) });
      case "pipe":
        // `.transform()` on a schema is the route author's opt-out: its input is kept as
        // declared (Zod's strip mode), as before for a top-level schema. The provider callback
        // of IAM-07 and the development OIDC authorize (iam/dev-sign-in) use it for third-party query
        // parameters they cannot list. (confirm: S10 names no escape hatch for inputs a third
        // party shapes) Any other pipe is walked on its input side only: the output side
        // parses what the input made, not the request.
        if (defOf(def.out as ZodType).type === "transform") return schema;
        return rebuilt({ in: walk(def.in) });
      case "intersection":
        // Each side of an intersection sees the keys of the other, so strict sides would refuse
        // every body. (confirm: an intersection is not an allow-list; route schemas merge
        // objects with `.extend()` or a spread shape instead)
        return schema;
      default:
        return WRAPPERS.has(def.type) ? rebuilt({ innerType: walk(def.innerType) }) : schema;
    }
  } finally {
    seen.delete(schema);
  }
}

/**
 * The schema as an allow-list (S10): every object in it, at any depth (inside arrays,
 * unions, records, tuples, optional, nullable and default wrappers, the input of a pipe that is
 * not a `.transform()`), is
 * made strict, so an unknown field anywhere in the body or query is a `validation_failed`,
 * never dropped silently. Refinements and checks of each schema are kept (the def is cloned
 * with its checks).
 */
export function allowList<T>(schema: ZodType<T>): ZodType<T> {
  return strictDeep(schema as ZodType, new Set()) as unknown as ZodType<T>;
}

// (confirm: the key of an error that belongs to the whole body or query, not to one field)
const ROOT_KEY = "_";

function pathKey(path: readonly PropertyKey[]): string {
  return path.length === 0 ? ROOT_KEY : path.map((part) => String(part)).join(".");
}

/**
 * Zod issues → the `errors` member, field path → messages. The messages are Zod's own: they
 * name the expected type or format and never repeat the received value.
 * (confirm: doc 06 §1 "Localisation" asks for externalised error keys; the specs define none
 * for validation messages yet.)
 */
function fieldErrors(error: z.ZodError): Record<string, string[]> {
  const errors: Record<string, string[]> = Object.create(null) as Record<string, string[]>;
  const add = (key: string, message: string): void => {
    (errors[key] ??= []).push(message);
  };
  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) add(pathKey([...issue.path, key]), "Unknown field");
    } else {
      add(pathKey(issue.path), issue.message);
    }
  }
  return { ...errors };
}

export function validationProblem(error: z.ZodError): ProblemError {
  return new ProblemError("validation_failed", 422, { errors: fieldErrors(error) });
}

type ValidationResult = { value: unknown } | { error: Error };

/**
 * Fastify validator compiler: the route's `schema.body` and `schema.querystring` are the Zod
 * schemas themselves. A failure is returned as the 422 problem, which Fastify hands to the
 * error handler.
 */
export function zodValidatorCompiler({ schema }: { schema: unknown }): (data: unknown) => ValidationResult {
  if (!(schema instanceof z.ZodType)) {
    throw new TypeError("route schemas must be Zod schemas (AP-05 route())");
  }
  return (data) => {
    const result = schema.safeParse(data);
    return result.success ? { value: result.data } : { error: validationProblem(result.error) };
  };
}

function toJsonSchema(schema: unknown): unknown {
  if (!(schema instanceof z.ZodType)) return schema;
  // The request side of the schema, in the JSON Schema dialect of OpenAPI 3.0 (the document
  // `@fastify/swagger` builds); a type JSON Schema cannot express is documented as "any".
  return z.toJSONSchema(schema, { target: "openapi-3.0", io: "input", unrepresentable: "any" });
}

/** `transform` of `@fastify/swagger`: the Zod parts of a route schema as JSON Schema. */
export function swaggerTransform<S, U>({ schema, url }: { schema: S; url: U }): { schema: S; url: U } {
  if (typeof schema !== "object" || schema === null) return { schema, url };
  const converted: Record<string, unknown> = { ...(schema as Record<string, unknown>) };
  for (const part of ["body", "querystring"] as const) {
    if (converted[part] !== undefined) converted[part] = toJsonSchema(converted[part]);
  }
  return { schema: converted as S, url };
}

// --- Wire formats (behaviour 5, doc 06 §1) -------------------------------------------------

/**
 * Money in and out: a string with exactly 2 decimal places (`"8634.95"`), never a number.
 * The 10 integer digits are those of `decimal(12,2)`. No sign: (confirm) whether any request
 * carries a negative amount; a schema that needs one declares it itself.
 */
export const money = z.string().regex(/^(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/, "Expected an amount with 2 decimal places");

function isCalendarDate(value: string): boolean {
  const at = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value && value >= "1900";
}

/** A calendar date `YYYY-MM-DD` that exists, from 1900 on. */
export const isoDate = z
  .string()
  .regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/, "Expected a date YYYY-MM-DD")
  .refine(isCalendarDate, "Expected a date YYYY-MM-DD");

/** An instant in UTC with the `Z` suffix (`2026-12-11T09:30:00Z`, fraction optional). */
export const instant = z
  .string()
  .regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?Z$/, "Expected a UTC timestamp ending in Z")
  .refine((value) => !Number.isNaN(Date.parse(value)), "Expected a UTC timestamp ending in Z");

/** An instant for a response body: ISO-8601 in UTC with `Z`. */
export function formatInstant(at: Date): string {
  return at.toISOString();
}
