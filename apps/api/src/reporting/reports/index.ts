/** RPT-01 the routes: dashboards, reports and their files. A role asks only for what its list names; a partner only for itself. */
import { z } from "zod";
import { audit } from "../../platform/audit/index.js";
import { accessFor, actorOf, isStaff, principalOf, requireModule, type Principal, type RoleName } from "../../platform/authz/index.js";
import type { Database } from "../../platform/db/index.js";
import { isoDate, pageOf, pageShape, paginate, problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { type ColumnDef, tableFile } from "../../platform/tabular/index.js";
import { DASHBOARDS, type DashboardName, REPORTS, type Report, type ReportName, runReport, type Scope } from "./reports.js";

export { DASHBOARDS, REPORTS, runReport } from "./reports.js";

const MAX_EXPORT_ROWS = 50_000;
const period = z.object({ from: isoDate, to: isoDate });
const ordered = (value: { from: string; to: string }): boolean => value.to >= value.from && Date.parse(value.to) - Date.parse(value.from) <= 3 * 366 * 86_400_000;
const PERIOD_RULE = { path: ["to"], message: "Must follow the start by three years at most" };

function scopeOf(principal: Principal, roles: readonly RoleName[], asked: { from: string; to: string }): Scope {
  if (!principal.roles.some((role) => roles.includes(role))) throw problem("forbidden");
  const { from, to } = asked;
  if (isStaff(principal) && principal.roles.some((role) => role !== "partner" && roles.includes(role))) return { from, to };
  if (principal.partnerId === undefined) throw problem("forbidden");
  return { from, to, partnerId: principal.partnerId };
}
const kindOf = (key: string): ColumnDef["kind"] => (key.endsWith("_amount") ? "money" : key.endsWith("_percent") ? "percent" : key.endsWith("_count") ? "integer" : key.endsWith("_on") ? "date" : "text");

export function reportRoutes(db: Database): Route[] {
  return [
    route({ method: "GET", path: "/dashboard/:name", access: accessFor("GET", "/dashboard/:name"), query: period.refine(ordered, PERIOD_RULE),
      handler: ({ request, params, query }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "reporting");
        if (!Object.hasOwn(DASHBOARDS, params["name"] ?? "")) throw problem("not_found");
        const board = DASHBOARDS[params["name"] as DashboardName];
        return board.build(trx, scopeOf(principalOf(request), board.roles, query));
      }) }),
    route({ method: "GET", path: "/reports/:name", access: accessFor("GET", "/reports/:name"), query: z.object({ ...pageShape, ...period.shape, format: z.enum(["json", "xlsx", "csv"]).default("json") }).refine(ordered, PERIOD_RULE),
      handler: async ({ request, params, query, reply }) => {
        const name = params["name"] ?? "";
        if (!Object.hasOwn(REPORTS, name)) throw problem("not_found");
        const report: Report = REPORTS[name as ReportName];
        const scope = scopeOf(principalOf(request), report.roles, query);
        if (query.format === "json") {
          return db.withTransaction(actorOf(request), async (trx) => {
            await requireModule(trx, "reporting");
            const page = pageOf(query);
            const offset = page.after === undefined ? 0 : z.number().int().min(0).max(1_000_000).safeParse(page.after.offset);
            if (typeof offset === "object" && !offset.success) throw problem("bad_request");
            const start = typeof offset === "number" ? offset : offset.data;
            const rows = await runReport(trx, name as ReportName, scope, page.limit, start);
            const result = paginate(rows, page, () => ({ offset: start + page.limit - 1 }));
            return { columns: report.columns, data: result.data, meta: result.meta };
          });
        }
        const rows = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "reporting");
          const found = await runReport(trx, name as ReportName, scope, MAX_EXPORT_ROWS + 1, 0);
          if (found.length > MAX_EXPORT_ROWS) throw problem("validation_failed", { errors: { to: ["Choose a shorter period"] } });
          await audit(trx, { action: "report_exported", entityType: "report", entityId: name, metadata: { from: query.from, to: query.to, format: query.format, rows: found.length } });
          return found;
        });
        const file = await tableFile(query.format, report.columns.map(({ key, label }) => ({ key, header: label, kind: kindOf(key) }) as ColumnDef), rows);
        void reply.type(file.mediaType).header("Cache-Control", "private, no-store").header("Content-Disposition", `attachment; filename="${name} ${query.from} ${query.to}.${query.format}"`);
        return file.bytes;
      } }),
  ];
}
