// ENT-01/02. The placement and actor have already been bound by AP-02 and IAM.
import { sql } from "kysely";
import { z } from "zod";
import { audit } from "../audit/index.js";
import type { Database, Db } from "../db/index.js";
import { problem, route } from "../http/index.js";
import { MODULES, canStart, type AccessSnapshot, type ModuleName } from "./entitlements.js";
import { actorOf, principalOf } from "./guard.js";
import { accessFor } from "./matrix.js";
import type { Principal } from "./principal.js";

const names = (values: string[]) => new Set(MODULES.filter(name => values.includes(name)));

async function policy(tx: Db, updating = false): Promise<AccessSnapshot> {
  // Serialize preference changes with business writes without granting row updates to members.
  const lock = sql`'platform.module_access'::regclass::oid::bigint`;
  if (updating) await sql`select pg_advisory_xact_lock(${lock})`.execute(tx);
  else await sql`select pg_advisory_xact_lock_shared(${lock})`.execute(tx);
  const state = await tx.selectFrom("platform.module_access").selectAll().select([
    sql<string>`current_setting('app.tenant_id')`.as("tenant"),
    sql<number>`current_setting('app.placement_epoch')::integer`.as("epoch"),
  ]).executeTakeFirst();
  if (!state) throw problem("forbidden");
  return { tenantId: state.tenant, epoch: state.epoch, active: true, revision: state.revision,
    installed: names(state.installed), included: names(state.included), ready: names(state.ready), enabled: names(state.enabled) };
}

function effective(state: AccessSnapshot) {
  // IAM sessions are scoped to the placement by RLS. No session fields come from the client.
  const session = { tenantId: state.tenantId, epoch: state.epoch, activeMember: true };
  return MODULES.filter(name => canStart(state, session, name));
}

/** Whether a module may be used now: for a job, which skips its work instead of refusing a request. */
export async function moduleEnabled(tx: Db, name: ModuleName): Promise<boolean> {
  return effective(await policy(tx)).includes(name);
}

export async function requireModule(tx: Db, name: ModuleName) {
  const state = await policy(tx);
  if (!effective(state).includes(name)) throw problem("module_unavailable", { status: 403 });
}

const change = z.strictObject({
  revision: z.number().int().positive(),
  reason: z.string().trim().min(1).max(300),
  changes: z.partialRecord(z.enum(MODULES), z.boolean()).refine(value => Object.keys(value).length > 0),
  preview: z.boolean().optional(),
});

function describe(state: AccessSnapshot) {
  return { revision: state.revision, configured: [...state.enabled], effective: effective(state) };
}

/** `mayConvertQuotes` answers for the settings and the caller, without the state of the module. */
export function moduleRoutes(db: Database, mayConvertQuotes: (principal: Principal) => Promise<boolean>) {
  return [
    route({ method: "GET", path: "/me/capabilities", access: accessFor("GET", "/me/capabilities"),
      handler: async ({ request, reply }) => {
        void reply.header("Cache-Control", "private, no-store");
        const convertible = await mayConvertQuotes(principalOf(request));
        return db.withTransaction(actorOf(request), async tx => {
          const state = await policy(tx);
          const modules = effective(state);
          return { revision: state.revision, modules, quote_conversion: convertible && modules.includes("policies") };
        });
      } }),
    route({ method: "GET", path: "/settings/modules", access: accessFor("GET", "/settings/modules"),
      handler: ({ request }) => db.withTransaction(actorOf(request), async tx => describe(await policy(tx))) }),
    route({ method: "PATCH", path: "/settings/modules", access: accessFor("PATCH", "/settings/modules"),
      stepUp: "user_admin", body: change,
      handler: ({ request, body }) => db.withTransaction(actorOf(request), async tx => {
        const state = await policy(tx, true);
        if (body.revision !== state.revision) throw problem("revision_conflict", { status: 409 });
        const enabled = new Set(state.enabled);
        for (const key of MODULES) {
          if (body.changes[key] === true) enabled.add(key);
          if (body.changes[key] === false) enabled.delete(key);
        }
        const next = { ...state, enabled, revision: state.revision + 1 };
        const available = effective(next);
        const blocked = MODULES.filter(key => body.changes[key] === true && !available.includes(key));
        if (blocked.length) throw problem("unmet_prerequisites", { status: 422, errors: { changes: blocked } });
        const affected = effective(state).filter(key => !available.includes(key));
        if (body.preview) return { ...describe(next), revision: state.revision, affected };
        const result = await tx.updateTable("platform.module_access").set({ enabled: [...enabled], revision: next.revision })
          .where("revision", "=", state.revision).executeTakeFirst();
        if (result.numUpdatedRows !== 1n) throw problem("revision_conflict", { status: 409 });
        await audit(tx, { action: "modules_changed", entityType: "module_access", entityId: state.tenantId,
          metadata: { reason: body.reason, revision: next.revision, affected },
          fieldChanges: { enabled: { before: [...state.enabled], after: [...enabled] } } });
        return { ...describe(next), affected };
      }) }),
  ];
}
