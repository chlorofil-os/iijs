// AP-00 wiring: the ChloroFilOS contract surface (doc 13 §6 Surface A) mounted on the AP-05
// Fastify app. The WS-01 store and WS-07 directory handlers are HTTP-agnostic
// (`(request) => {status, headers, body}`, workspace/http.ts); this adapter only routes, reads
// the JSON body within a limit and copies status, headers and body to the wire unchanged.
//
// The surface keeps its own problem shapes (the contract's `urn:chlorofil:problem:*` types), so
// it lives in an encapsulated Fastify scope with its own body parser, error handler and
// not-found handler; the request id and security headers of AP-05 still apply.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { isStaff, toActor } from "../platform/authz/index.js";
import { ProblemError, isUnstorableText, requireCsrf } from "../platform/http/index.js";
import type { Iam } from "./iam.js";
import { logger } from "../platform/observability/index.js";
import type { DirectoryHandlers } from "../workspace/directory/index.js";
import type { Handler, HandlerRequest, HandlerResponse } from "../workspace/http.js";
import type { ShareHandlers } from "../workspace/share/index.js";
import type { StoreHandlers } from "../workspace/store/index.js";
import type { SyncHandlers } from "../workspace/sync/index.js";

export const CONTRACT_BASE = "/api/chlorofil";

export interface ContractRoute {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Relative to `CONTRACT_BASE`, Fastify syntax (`/workspaces/:ws`). */
  path: string;
  handler: Handler;
}

export interface ContractSurfaceOptions {
  iam: Iam;
  routes: readonly ContractRoute[];
  /** Raw body cap; the handler enforces the exact document limit itself. */
  bodyLimit: number;
  /**
   * Routes that take over the reply (WS-03 L3 stream and its ticket), registered on the same
   * scope so they share its prefix, body parser and problem error handler. `csrf` is the AP-05
   * check the table routes run.
   */
  mount?: (scope: FastifyInstance, csrf: (request: FastifyRequest) => Promise<void>) => void;
}

/**
 * The route table of the contract surface: WS-07 directory, WS-01 store (L0 document, L1 cards),
 * WS-02 sync (L2) and WS-04 share (L4 grants, links, permissions), paths of `@chlorofil-os/core`
 * dist/contract/openapi.d.ts.
 */
export function contractRoutes(units: {
  directory: DirectoryHandlers;
  store: StoreHandlers;
  sync: SyncHandlers;
  share: ShareHandlers;
}): ContractRoute[] {
  const { directory, store, sync, share } = units;
  return [
    { method: "GET", path: "/capabilities", handler: directory.getCapabilities },
    { method: "GET", path: "/me", handler: directory.getMe },
    { method: "GET", path: "/workspaces", handler: directory.listWorkspaces },
    { method: "POST", path: "/workspaces", handler: directory.createWorkspace },
    { method: "GET", path: "/workspaces/:ws", handler: directory.getWorkspace },
    { method: "DELETE", path: "/workspaces/:ws", handler: directory.deleteWorkspace },
    { method: "GET", path: "/workspaces/:ws/document", handler: store.getDocument },
    { method: "PUT", path: "/workspaces/:ws/document", handler: store.putDocument },
    { method: "POST", path: "/workspaces/:ws/cards", handler: store.createCard },
    { method: "GET", path: "/workspaces/:ws/cards/:id", handler: store.getCard },
    { method: "PATCH", path: "/workspaces/:ws/cards/:id", handler: store.patchCard },
    { method: "DELETE", path: "/workspaces/:ws/cards/:id", handler: store.deleteCard },
    { method: "POST", path: "/workspaces/:ws/cards/:id/move", handler: store.moveCard },
    { method: "GET", path: "/workspaces/:ws/sync/pull", handler: sync.syncPull },
    { method: "POST", path: "/workspaces/:ws/sync/push", handler: sync.syncPush },
    { method: "GET", path: "/workspaces/:ws/cards/:id/permissions", handler: share.getEffectivePermissions },
    { method: "GET", path: "/workspaces/:ws/cards/:id/grants", handler: share.listGrants },
    { method: "POST", path: "/workspaces/:ws/cards/:id/grants", handler: share.createGrant },
    { method: "DELETE", path: "/workspaces/:ws/cards/:id/grants/:grantId", handler: share.deleteGrant },
    { method: "GET", path: "/workspaces/:ws/cards/:id/links", handler: share.listLinkTokens },
    { method: "POST", path: "/workspaces/:ws/cards/:id/links", handler: share.createLinkToken },
    { method: "DELETE", path: "/workspaces/:ws/cards/:id/links/:linkId", handler: share.revokeLinkToken },
    { method: "POST", path: "/links/:token", handler: share.redeemLinkToken },
  ];
}

const PROBLEM_CONTENT_TYPE = "application/problem+json";

function problem(status: number, type: string, title: string): HandlerResponse {
  return { status, headers: { "content-type": PROBLEM_CONTENT_TYPE }, body: { type, title, status } };
}

const notFound = (): HandlerResponse => problem(404, "urn:chlorofil:problem:not-found", "Not found");

function send(reply: FastifyReply, response: HandlerResponse): FastifyReply {
  void reply.code(response.status);
  for (const [name, value] of Object.entries(response.headers)) void reply.header(name, value);
  // no-transform: a compressing proxy (Caddy `encode`) would rewrite the ETag to "<rev>-zstd"
  // and every If-Match would then fail with 412. The routes also opt out of AP-05's gzip.
  void reply.header("cache-control", "no-store, no-transform");
  // 204 and 304 carry no body, nor does a response whose handler returned none.
  if (response.body === undefined || response.status === 204 || response.status === 304) return reply.send();
  if (!reply.hasHeader("content-type")) void reply.header("content-type", "application/json");
  return reply.send(JSON.stringify(response.body));
}

function headersOf(request: FastifyRequest): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    out[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}

/** The query as single strings, the last value of a repeated key (as `URLSearchParams` gives it). */
function queryOf(request: FastifyRequest): Record<string, string> {
  return Object.fromEntries(new URL(request.url, "http://localhost").searchParams);
}

class BadJsonError extends Error {
  readonly statusCode = 400;
  constructor() {
    super("body is not JSON");
  }
}

/** Regexes of the route paths, to answer 405 for a known path with another method. */
function pathPattern(path: string): RegExp {
  return new RegExp(`^${path.replace(/:[A-Za-z]+/g, "[^/]+")}$`);
}

export async function mountContractSurface(server: FastifyInstance, options: ContractSurfaceOptions): Promise<void> {
  const csrf = requireCsrf(options.iam.csrf);
  const patterns = options.routes.map((item) => ({ method: item.method, pattern: pathPattern(item.path) }));

  await server.register(
    async (scope) => {
      // Every body is JSON whatever its content type, as the contract client sends it; an empty
      // body is no body.
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: options.bodyLimit }, (_request, raw, done) => {
        const buffer = raw as Buffer;
        if (buffer.length === 0) {
          done(null, undefined);
          return;
        }
        try {
          done(null, JSON.parse(buffer.toString("utf8")) as unknown);
        } catch {
          done(new BadJsonError(), undefined);
        }
      });

      scope.setErrorHandler((error, request, reply) => {
        if (error instanceof ProblemError && error.status === 403) {
          return send(reply, problem(403, "urn:chlorofil:problem:forbidden", "Forbidden"));
        }
        const status = (error as { statusCode?: unknown }).statusCode;
        if (status === 413) return send(reply, problem(413, "urn:chlorofil:problem:payload-too-large", "Payload too large"));
        if (error instanceof BadJsonError || status === 400) {
          return send(reply, problem(400, "urn:chlorofil:problem:validation-failed", "Body is not valid JSON"));
        }
        // PostgreSQL refused a zero byte in a text or `\u0000` in a JSON document of the request: the client's input.
        if (isUnstorableText(error)) {
          return send(reply, problem(400, "urn:chlorofil:problem:validation-failed", "Body holds a character that cannot be stored"));
        }
        // The cause goes to the log (masked by AP-15) only; the route pattern, not the URL.
        logger.error("contract request failed", { request_id: request.id, method: request.method, route: request.routeOptions.url, err: error });
        return send(reply, problem(500, "about:blank", "Internal server error"));
      });

      scope.setNotFoundHandler((request, reply) => {
        const path = new URL(request.url, "http://localhost").pathname.slice(CONTRACT_BASE.length);
        const known = patterns.some((item) => item.pattern.test(path));
        return send(reply, known ? problem(405, "about:blank", "Method not allowed") : notFound());
      });

      for (const item of options.routes) {
        scope.route({
          method: item.method,
          url: item.path,
          // AP-05 gzips globally; a re-encoded body would carry a changed ETag (see `send`).
          compress: false,
          decompress: false,
          bodyLimit: options.bodyLimit,
          handler: async (request, reply) => {
            const session = item.path === "/capabilities" ? null : await options.iam.authenticator.sessionOf(request);
            const principal = session?.principal;
            if (item.path !== "/capabilities") {
              if (!principal) return send(reply, problem(401, "urn:chlorofil:problem:unauthenticated", "Sign in required"));
              if (principal.loginBlocked || (principal.authLevel === 1 && principal.multiFactorRequired)) {
                return send(reply, problem(403, "urn:chlorofil:problem:forbidden", "Forbidden"));
              }
              await csrf(request);
            }
            const hasBody = item.method !== "GET" && item.method !== "DELETE";
            const input: HandlerRequest = {
              caller: principal && session ? {
                userId: principal.userId, roles: principal.roles, actor: toActor(principal),
                sessionId: principal.sessionId, staff: isStaff(principal), via: session.kind,
              } : null,
              params: request.params as Record<string, string>,
              query: queryOf(request),
              headers: headersOf(request),
              body: hasBody ? request.body : undefined,
            };
            return send(reply, await item.handler(input));
          },
        });
      }
      options.mount?.(scope, csrf);
    },
    { prefix: CONTRACT_BASE },
  );
}
