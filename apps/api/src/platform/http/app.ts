// AP-05 http, the app (specs/16 "## AP-05"): the Fastify instance with the conventions of
// doc 06 §1 built in once (C-9), and `route()`, the only way a unit declares a route.
//
// What every request gets here: a request id (behaviour 3), the security headers and CORS for
// the one public origin (7, 8), gzip (8), the JSON body cap (9), problem+json for every
// failure (1), and per route: the CSRF check (7), the access and step-up guards, validation
// against the Zod allow-lists (2) and the idempotency key (6).
import compress from "@fastify/compress";
import cors from "@fastify/cors";
import swagger from "@fastify/swagger";
import { fastify } from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodType } from "zod";
import type { Config } from "../config/index.js";
import { logger, metrics } from "../observability/index.js";
import type { Logger } from "../observability/index.js";
import { CSRF_HEADER, requireCsrf } from "./csrf.js";
import type { CsrfVerifier } from "./csrf.js";
import { JSON_BODY_LIMIT_BYTES, REQUEST_ID_HEADER, UPLOAD_LIMIT_BYTES, requestIdOf, securityHeaders } from "./headers.js";
import { IDEMPOTENCY_KEY_HEADER, readIdempotencyKey } from "./idempotency.js";
import { PROBLEM_CONTENT_TYPE, asProblemError, problem, toProblem } from "./problem.js";
import { allowList, swaggerTransform, zodValidatorCompiler } from "./validation.js";

declare module "fastify" {
  interface FastifyContextConfig {
    /** The label of the request metrics (AP-15 error rate); set by `register` on every route. */
    routeGroup?: string;
  }
}

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * The access rule of a route. The type is owned by AP-18, which depends on this unit, so it
 * cannot be imported here (doc 14 §2 rule 3): this is the structural form this unit needs,
 * and AP-18's `AccessRule` (roles narrowed to `RoleName`) is assignable to it.
 * (confirm: the LLD writes `access: AccessRule /* AP-18 *\/` on a type of the lower unit)
 */
export type AccessRule =
  | { roles: readonly string[]; own?: "partner" | "user"; secondFactor?: boolean; public?: false }
  | { public: true };

/**
 * The name of a step-up action. The names are owned by IAM-09 (a higher layer); its guard
 * refuses a name that is not registered. (confirm: same inversion as `AccessRule`)
 */
export type StepUpActionName = string;

/** What a handler receives. `body` and `query` are the validated values, nothing else. */
export interface RequestContext<B, Q> {
  /** The parsed body; undefined when the route declares no body schema. */
  body: B;
  /** The parsed query; undefined when the route declares no query schema. */
  query: Q;
  /** The path parameters as written in the URL; the handler validates them (ids are UUIDs). */
  params: Readonly<Record<string, string>>;
  /** For audit rows and outgoing calls. */
  requestId: string;
  /** The `Idempotency-Key` of the request, on a route with `idempotent: true` (behaviour 6). */
  idempotencyKey: string | undefined;
  /** The AP-15 logger bound to the request id. */
  log: Logger;
  request: FastifyRequest;
  /** For a status other than 200 and for response headers (`etag`, `deprecated`). */
  reply: FastifyReply;
}

/**
 * Returns the response body (sent as JSON with the status set on `reply`, 200 by default).
 * Returning nothing sends no body: `204`, or the status already set (`304` after `etag`).
 * A failure is thrown as `problem(code, …)`.
 */
export type Handler<B, Q, R> = (ctx: RequestContext<B, Q>) => Promise<R> | R;

export interface RouteDef<B, Q, R> {
  method: Method;
  /** Relative to the prefix the route is registered under (`/quotes/:id`). */
  path: string;
  body?: ZodType<B>;
  query?: ZodType<Q>;
  access: AccessRule;
  stepUp?: StepUpActionName;
  idempotent?: boolean;
  /**
   * The request body is an upload: the cap is 5 MB instead of 256 KB (behaviour 9).
   * (confirm: not in the LLD's `RouteDef`; added because the cap has to be chosen per route.
   * The transport of an upload (multipart or raw) is not specified: the content-type parser
   * is registered by the unit that owns uploads, AP-10.)
   */
  upload?: boolean;
  handler: Handler<B, Q, R>;
}

/** A checked route definition, ready for `App.register`. Built by `route()` only. */
export interface Route {
  readonly method: Method;
  readonly path: string;
  readonly access: AccessRule;
  readonly stepUp: StepUpActionName | undefined;
  readonly idempotent: boolean;
  readonly upload: boolean;
  readonly body: ZodType | undefined;
  readonly query: ZodType | undefined;
  readonly invoke: (ctx: RequestContext<unknown, unknown>) => Promise<unknown>;
}

const METHODS: readonly Method[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];

function isAccessRule(rule: unknown): rule is AccessRule {
  if (typeof rule !== "object" || rule === null) return false;
  const { public: isPublic, roles } = rule as { public?: unknown; roles?: unknown };
  if (isPublic === true) return true;
  return Array.isArray(roles) && roles.length > 0 && roles.every((role) => typeof role === "string");
}

/**
 * Declares a route. Throws on a definition that breaks a convention, so a wrong route stops
 * the start-up instead of being served:
 * - no access rule (AP-18 behaviour 1: deny by default, no unguarded route);
 * - `idempotent` on anything but a POST (behaviour 6);
 * - a body schema on a GET.
 * The body and query schemas become allow-lists: unknown fields are rejected (S10).
 */
export function route<B = undefined, Q = undefined, R = unknown>(def: RouteDef<B, Q, R>): Route {
  const label = `${String(def.method)} ${String(def.path)}`;
  if (!METHODS.includes(def.method)) throw new TypeError(`route ${label}: unknown method`);
  if (typeof def.path !== "string" || !def.path.startsWith("/")) throw new TypeError(`route ${label}: path must start with "/"`);
  if (!isAccessRule(def.access)) throw new TypeError(`route ${label}: an access rule is required`);
  if (def.idempotent === true && def.method !== "POST") throw new TypeError(`route ${label}: idempotent is for POST only`);
  if (def.body !== undefined && def.method === "GET") throw new TypeError(`route ${label}: a GET has no body`);
  if (def.upload === true && def.method === "GET") throw new TypeError(`route ${label}: a GET has no upload`);
  if (typeof def.handler !== "function") throw new TypeError(`route ${label}: a handler is required`);

  const handler = def.handler as (ctx: RequestContext<unknown, unknown>) => unknown;
  return Object.freeze({
    method: def.method,
    path: def.path,
    access: def.access,
    stepUp: def.stepUp,
    idempotent: def.idempotent === true,
    upload: def.upload === true,
    body: def.body === undefined ? undefined : (allowList(def.body) as ZodType),
    query: def.query === undefined ? undefined : (allowList(def.query) as ZodType),
    invoke: async (ctx: RequestContext<unknown, unknown>) => handler(ctx),
  });
}

/** A guard in front of a handler: resolves to let the request through, throws a problem to refuse it. */
export type RouteHook = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

/**
 * The guards of the higher units, handed in by AP-00 (port, doc 14 §6 pattern): `access` is
 * AP-18 `requireAccess(rule)`, `stepUp` is IAM-09 `requireStepUp(action)`. Both are called
 * once per route at registration, so a guard that refuses a rule or an unregistered action
 * (IAM-09 behaviour 5) fails the start-up. (confirm: the port; see `AccessRule`)
 */
export interface RouteGuards {
  access(rule: AccessRule): RouteHook;
  stepUp(action: StepUpActionName): RouteHook;
}

export interface CreateAppOptions {
  config: Config;
  /** IAM-04's check of the CSRF token against `iam.sessions.csrf_token_hash`. */
  csrf: CsrfVerifier;
  guards: RouteGuards;
}

export interface App {
  /** The Fastify instance: AP-00 listens and closes on it. Routes go through `register`. */
  readonly server: FastifyInstance;
  /** Adds routes under a prefix (`/api/v1` for the domain API, doc 06 §1). */
  register(prefix: string, routes: readonly Route[]): void;
  /** Every registered route with its access rule, for the route × role check of AP-18. */
  routes(): readonly { method: Method; path: string; access: AccessRule }[];
}

/** The base path of the domain API (doc 06 §1). */
export const API_PREFIX = "/api/v1";

// (confirm: the label of the error-rate metric of AP-15 is the first path segment of the
// route (`quotes`, `policies`, `auth`); the specs do not define "route group")
function routeGroupOf(path: string): string {
  const first = path.split("/").find((segment) => segment !== "" && !segment.startsWith(":"));
  return first ?? "root";
}

const UNMATCHED_GROUP = "unmatched";

function sendProblem(request: FastifyRequest, reply: FastifyReply, error: unknown): void {
  const failure = asProblemError(error);
  if (failure.status >= 500) {
    // The cause goes to the log (masked by AP-15) and nowhere else. The route pattern is
    // logged, not the URL: a query string may hold personal data.
    logger.error("request failed", { request_id: request.id, method: request.method, route: request.routeOptions?.url, err: error });
  }
  if (reply.sent) return;
  if (failure.retryAfterSeconds !== undefined) {
    void reply.header("retry-after", String(Math.max(0, Math.ceil(failure.retryAfterSeconds))));
  }
  void reply.code(failure.status).header("content-type", PROBLEM_CONTENT_TYPE).send(JSON.stringify(toProblem(failure, request.id)));
}

/** The regular expression of a route path: a `:param` segment matches any one segment. */
function pathPattern(path: string): RegExp {
  const escaped = path.split("/").map((segment) => (segment.startsWith(":") ? "[^/]+" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  return new RegExp(`^${escaped.join("/")}$`);
}

/**
 * The methods the registered routes answer on `pathname`, in a fixed order; HEAD with GET, as
 * Fastify answers it for every GET route. Empty when no route has the path.
 */
function allowedMethodsOf(routes: readonly { method: Method; path: string }[], pathname: string): string[] {
  const methods = new Set<string>();
  for (const item of routes) if (pathPattern(item.path).test(pathname)) methods.add(item.method);
  if (methods.has("GET")) methods.add("HEAD");
  return ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].filter((method) => methods.has(method));
}

/**
 * Builds the app. Asynchronous because the Fastify plugins (OpenAPI, gzip, CORS) must be
 * loaded before the first route is added.
 */
export async function createApp(options: CreateAppOptions): Promise<App> {
  const { config, guards } = options;
  const csrfHook = requireCsrf(options.csrf);
  const headers = securityHeaders(config.http.publicOrigin);
  const registered: { method: Method; path: string; access: AccessRule }[] = [];

  const server: FastifyInstance = fastify({
    // Logging is AP-15's (masked); Fastify's own logger stays off.
    logger: false,
    bodyLimit: JSON_BODY_LIMIT_BYTES,
    trustProxy: config.http.trustedProxies ?? false,
    genReqId: requestIdOf,
    frameworkErrors: (error, request, reply) => {
      sendProblem(request, reply, error);
    },
  });

  server.setValidatorCompiler(zodValidatorCompiler);
  server.setErrorHandler((error, request, reply) => {
    sendProblem(request, reply, error);
  });
  server.setNotFoundHandler((request, reply) => {
    // A path a route has, asked with a method none of its routes has: 405 with `Allow`
    // (RFC 9110 §15.5.6), in the problem style of every other failure. (OQ-89)
    const allowed = allowedMethodsOf(registered, new URL(request.url, "http://localhost").pathname);
    if (allowed.length > 0) {
      void reply.header("allow", allowed.join(", "));
      sendProblem(request, reply, problem("method_not_allowed"));
      return;
    }
    sendProblem(request, reply, problem("not_found"));
  });

  const authority = new URL(config.http.publicOrigin).host.toLowerCase();
  server.addHook("onRequest", async (request, reply) => {
    void reply.header(REQUEST_ID_HEADER, request.id);
    void reply.headers(headers);
    // TEN-01: the ingress preserves Host. Never route using client forwarded headers.
    if (request.headers.host?.toLowerCase() !== authority &&
        request.url !== "/healthz" && request.url !== "/readyz") {
      // The same RFC 9457 problem as an unknown route, with the request id: a foreign Host
      // learns nothing more than "not found".
      sendProblem(request, reply, problem("not_found"));
      return reply;
    }
  });
  server.addHook("onResponse", async (request, reply) => {
    const group = request.routeOptions.config.routeGroup ?? UNMATCHED_GROUP;
    metrics.countRequest(group, reply.statusCode);
  });

  // OpenAPI from the route schemas (C-9). (confirm: title and version of the generated
  // document; the authored contract is CD-01, this one is what the server really accepts)
  await server.register(swagger, {
    openapi: { openapi: "3.0.3", info: { title: "calc-v2 domain API", version: "1" } },
    transform: swaggerTransform,
  });
  await server.register(compress, { global: true, encodings: ["gzip"] });
  // Explicit origin, no wildcard (S15). The PWA, `/api/v1` and the contract surface share one
  // origin (doc 20), so the public origin is the only one allowed. (confirm: no further origins)
  await server.register(cors, {
    origin: [config.http.publicOrigin],
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["authorization", "content-type", "if-none-match", CSRF_HEADER, IDEMPOTENCY_KEY_HEADER, REQUEST_ID_HEADER],
    exposedHeaders: ["deprecation", "etag", "retry-after", "sunset", REQUEST_ID_HEADER],
  });

  function add(prefix: string, item: Route): void {
    const url = `${prefix}${item.path}`;
    // Guards run before validation, so a caller who may not use the route learns nothing
    // about its schema: CSRF, then access, then step-up.
    const preValidation: RouteHook[] = [csrfHook, guards.access(item.access)];
    if (item.stepUp !== undefined) preValidation.push(guards.stepUp(item.stepUp));

    const schema: { body?: ZodType; querystring?: ZodType } = {};
    if (item.body !== undefined) schema.body = item.body;
    if (item.query !== undefined) schema.querystring = item.query;

    server.route({
      method: item.method,
      url,
      schema,
      ...(item.upload ? { bodyLimit: UPLOAD_LIMIT_BYTES } : {}),
      config: { routeGroup: routeGroupOf(item.path) },
      preValidation,
      handler: async (request, reply) => {
        const result = await item.invoke({
          body: item.body === undefined ? undefined : request.body,
          query: item.query === undefined ? undefined : request.query,
          params: request.params as Readonly<Record<string, string>>,
          requestId: request.id,
          idempotencyKey: item.idempotent ? readIdempotencyKey(request.headers) : undefined,
          log: logger.child({ request_id: request.id }),
          request,
          reply,
        });
        if (reply.sent) return reply;
        if (result === undefined) {
          if (reply.statusCode === 200) void reply.code(204);
          return reply.send();
        }
        return reply.send(result);
      },
    });
    registered.push({ method: item.method, path: url, access: item.access });
  }

  return {
    server,
    register(prefix, routes) {
      for (const item of routes) add(prefix, item);
    },
    routes: () => registered.slice(),
  };
}
