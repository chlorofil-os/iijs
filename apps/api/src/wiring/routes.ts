// AP-00 wiring: routes. The domain API at `/api/v1` (AP-05 `route()` definitions of each unit,
// guarded by the AP-18 matrix), the public routes outside it (the dynamic manifest at the site
// root and the fs storage download) and the AP-15 health endpoints.
//
// Several platform units expose HTTP-agnostic route objects (AP-07 `GET /audit-log`, AP-11
// settings, AP-09 fs download); the adapters below turn them into AP-05 routes with the access
// rule of the matrix (`accessFor`), so a route missing from the matrix fails the start-up.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { auditLogQuerySchema, listAuditLog, withAuditContext } from "../platform/audit/index.js";
import type { AuditLogQuery, AuditRoleName } from "../platform/audit/index.js";
import { accessFor, actorOf, moduleRoutes, isRoleName, matrix, optionalPrincipalOf, principalOf, routeKey } from "../platform/authz/index.js";
import type { Principal } from "../platform/authz/index.js";
import type { Database } from "../platform/db/index.js";
import type { Documents } from "../platform/documents/index.js";
import { API_PREFIX, problem, route } from "../platform/http/index.js";
import type { App, RequestContext, Route } from "../platform/http/index.js";
import { healthRoutes } from "../platform/observability/index.js";
import type { ReadinessCheck } from "../platform/observability/index.js";
import { featureFlags, partnerSelfBookingEnabled, SettingValidationError, settingsRoutes } from "../platform/settings/index.js";
import type { Partners } from "../partners/partners/index.js";
import type { Settings, SettingsRoute } from "../platform/settings/index.js";
import type { Storage } from "../platform/storage/index.js";

/**
 * The units whose routes `/api/v1` serves, built by AP-00 in dependency order. Each unit with
 * routes adds its instance here and its `routes` to `domainRoutes`.
 */
export interface DomainUnits {
  db: Database;
  settings: Settings;
  documents: Documents;
}

// ---------------------------------------------------------------- adapters

/** AP-07 `GET /audit-log` (super_admin): filters and cursor pagination of the route object. */
function auditRoutes(db: Database): Route[] {
  return [
    route<undefined, AuditLogQuery, unknown>({
      method: "GET",
      path: "/audit-log",
      query: auditLogQuerySchema as unknown as z.ZodType<AuditLogQuery>,
      access: accessFor("GET", "/audit-log"),
      handler: async ({ request, query }) => listAuditLog(db, actorOf(request), query),
    }),
  ];
}

function settingsRoute(list: readonly SettingsRoute[], method: SettingsRoute["method"], path: SettingsRoute["path"]): SettingsRoute {
  const found = list.find((item) => item.method === method && item.path === path);
  if (found === undefined) throw new Error(`AP-11 route ${method} ${path} is missing`);
  return found;
}

/** Copies the route object's status and headers to the reply and returns its body. */
async function answer(ctx: RequestContext<unknown, unknown>, run: () => ReturnType<SettingsRoute["handler"]>): Promise<unknown> {
  try {
    const response = await run();
    void ctx.reply.code(response.status);
    for (const [name, value] of Object.entries(response.headers)) void ctx.reply.header(name, value);
    return response.body;
  } catch (error) {
    if (error instanceof SettingValidationError) throw problem("validation_failed", { errors: error.errors });
    throw error;
  }
}

/**
 * AP-11 `GET /app-config` (public, served as `system`), `GET /settings`, `PATCH /settings`
 * (super_admin). The PATCH body is an object of setting keys; AP-11 validates every key against
 * its registry entry. Step-up for settings is left open by AP-11 behaviour 3 and the matrix has
 * no step-up action for it, so none is required here (confirm).
 */
function settingsDomainRoutes(db: Database, settings: Settings): Route[] {
  const objects = settingsRoutes(db, settings);
  const appConfig = settingsRoute(objects, "GET", "/app-config");
  const read = settingsRoute(objects, "GET", "/settings");
  const write = settingsRoute(objects, "PATCH", "/settings");
  return [
    route({
      method: "GET",
      path: "/app-config",
      access: accessFor("GET", "/app-config"),
      handler: (ctx) => answer(ctx, () => appConfig.handler({ actor: null })),
    }),
    route({
      method: "GET",
      path: "/settings",
      access: accessFor("GET", "/settings"),
      handler: (ctx) => answer(ctx, () => read.handler({ actor: actorOf(ctx.request) })),
    }),
    route<Record<string, unknown>, undefined, unknown>({
      method: "PATCH",
      path: "/settings",
      body: z.record(z.string(), z.unknown()),
      access: accessFor("PATCH", "/settings"),
      handler: (ctx) => answer(ctx, () => write.handler({ actor: actorOf(ctx.request), body: ctx.body })),
    }),
  ];
}

/** AP-10 download by id: a signed URL valid 10 minutes after the owner's read check. */
function documentRoutes(documents: Documents): Route[] {
  return [
    route({
      method: "GET",
      path: "/documents/:id",
      access: accessFor("GET", "/documents/:id"),
      handler: async ({ request, reply, params }) => {
        const result = await documents.signedDownload(principalOf(request), params["id"] ?? "");
        // The URL is a credential for 10 minutes: never cached.
        void reply.header("cache-control", "no-store");
        return result;
      },
    }),
  ];
}

/** Every `/api/v1` route of the units built so far. */
export function domainRoutes(units: DomainUnits, partners: Pick<Partners, "getPartner">): Route[] {
  const mayConvertQuotes = async (principal: Principal): Promise<boolean> => {
    if (!(await units.settings.getSetting(featureFlags)).quote_conversion) return false;
    if (principal.roles.some((role) => role === "operations" || role === "super_admin")) return true;
    const { partnerId } = principal;
    if (partnerId === undefined || !(await units.settings.getSetting(partnerSelfBookingEnabled))) return false;
    const partner = await units.db.withTransaction({ kind: "system" }, (trx) => partners.getPartner(trx, partnerId));
    return partner.status === "active" && partner.isSelfBookingEnabled;
  };
  return [...moduleRoutes(units.db, mayConvertQuotes), ...settingsDomainRoutes(units.db, units.settings), ...auditRoutes(units.db), ...documentRoutes(units.documents)];
}

// ---------------------------------------------------------------- registration

/** The role a request acts as, for `audit_log.actor_role_name`: the first role the route admits. */
function auditRoleOf(ctx: RequestContext<unknown, unknown>, item: Route): AuditRoleName | undefined {
  const principal = optionalPrincipalOf(ctx.request);
  if (principal === null) return undefined;
  const allowed = item.access.public === true ? principal.roles : principal.roles.filter((role) => (item.access as { roles: readonly string[] }).roles.includes(role));
  const role = allowed[0];
  return role !== undefined && isRoleName(role) ? role : undefined;
}

/**
 * Binds the AP-07 audit context (request id, client IP, acting role) around the handler, so the
 * audit rows a handler writes carry them. (confirm: AP-05 leaves this to the composition root)
 */
function withRequestAudit(item: Route): Route {
  return Object.freeze({
    ...item,
    invoke: (ctx: RequestContext<unknown, unknown>) => {
      const roleName = auditRoleOf(ctx, item);
      return withAuditContext(
        { requestId: ctx.requestId, ipAddress: ctx.request.ip, ...(roleName === undefined ? {} : { roleName }) },
        () => item.invoke(ctx),
      );
    },
  });
}

/** Registers domain routes under `/api/v1`. */
export function registerDomainRoutes(app: App, routes: readonly Route[]): void {
  app.register(API_PREFIX, routes.map(withRequestAudit));
}

/**
 * AP-00 test "route table equals the AP-18 matrix keys (no unguarded route)": every
 * registered `/api/v1` route must be a key of the matrix with the same rule. Matrix keys that
 * no unit serves yet are allowed while the units are being built. (confirm: tighten to equality
 * once every unit of doc 14 is wired)
 */
export function checkRouteTable(app: App): void {
  const problems: string[] = [];
  for (const item of app.routes()) {
    if (!item.path.startsWith(`${API_PREFIX}/`)) continue;
    const key = routeKey(item.method, item.path.slice(API_PREFIX.length));
    const rule = matrix[key];
    if (rule === undefined) problems.push(`${key}: not in the AP-18 matrix`);
    else if (rule !== item.access) problems.push(`${key}: access rule differs from the AP-18 matrix (use accessFor)`);
  }
  if (problems.length > 0) throw new Error(`route table does not match the AP-18 matrix:\n${problems.join("\n")}`);
}

// ---------------------------------------------------------------- outside /api/v1

/**
 * Public routes outside `/api/v1`, without a session:
 * - AP-11 `GET /manifest.webmanifest` at the site root, where the PWA links it (apps/web
 *   `pwa/index.ts`); rendered from the same settings as `/app-config`;
 * - AP-09 `GET /storage/download?t=…` of the fs driver: the signed token is the authorisation.
 */
export function mountPublicRoutes(server: FastifyInstance, units: { db: Database; settings: Settings; storage: Storage }): void {
  const manifest = settingsRoute(settingsRoutes(units.db, units.settings), "GET", "/manifest.webmanifest");
  server.route({
    method: "GET",
    url: manifest.path,
    handler: async (_request, reply) => {
      const response = await manifest.handler({ actor: null });
      void reply.code(response.status);
      for (const [name, value] of Object.entries(response.headers)) void reply.header(name, value);
      // A custom content type: Fastify does not serialise objects for it.
      return reply.send(JSON.stringify(response.body));
    },
  });

  for (const download of units.storage.routes) {
    server.route({
      method: download.method,
      url: download.path,
      // The stored bytes go out as stored (their checksum is what the token covers).
      compress: false,
      handler: async (request, reply) => {
        const response = await download.handler({ query: request.query as Record<string, unknown> });
        void reply.code(response.status);
        for (const [name, value] of Object.entries(response.headers)) void reply.header(name, value);
        if (response.body === undefined) {
          return reply.header("cache-control", "no-store").header("content-type", "text/plain; charset=utf-8").send("Not found");
        }
        return reply.send(response.body);
      },
    });
  }
}

/** `GET /healthz` and `GET /readyz` (AP-15), outside `/api/v1` and never cached. */
export function mountHealth(server: FastifyInstance, checks: readonly ReadinessCheck[]): void {
  for (const item of healthRoutes(checks)) {
    server.route({
      method: item.method,
      url: item.path,
      handler: async (_request, reply) => {
        const response = await item.handler();
        return reply.code(response.status).header("cache-control", "no-store").send(response.body);
      },
    });
  }
}
