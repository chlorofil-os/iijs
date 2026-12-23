// IAM-04 sessions, the background side (specs/16 "## IAM-04", behaviours 6 and 8; doc 14 §5):
// the AP-20 purger and the handlers of `UserDisabled`, `UserAnonymised` and
// `PartnerStatusChanged`. AP-00 registers them once it builds AP-16 and AP-20.
import { sql } from "kysely";
import type { Database } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { RETENTION_DEFAULTS } from "../../platform/housekeeping/index.js";
import type { Purger } from "../../platform/housekeeping/index.js";
import type { PrincipalEnricher } from "./hook.js";
import type { Sessions } from "./sessions.js";

/** (confirm: batch size) */
const PURGE_BATCH = 1000;

/**
 * Sessions 90 days after their absolute expiry or their revocation, whichever came first.
 * Their refresh tokens go with them (FK cascade); refresh rows are never deleted on their own,
 * since deleting a spent parent would cascade to its live child.
 */
export function sessionsPurger(db: Database): Purger {
  return {
    name: "iam.sessions",
    // (confirm: daily at 03:20 IST)
    schedule: "20 3 * * *",
    async run() {
      let purged = 0;
      for (;;) {
        const deleted = await db.withTransaction({ kind: "system" }, async (trx) => {
          const result = await sql`
            delete from iam.sessions where session_id in (
              select session_id from iam.sessions
               where least(coalesce(revoked_at, absolute_expires_at), absolute_expires_at)
                     < now() - make_interval(days => ${RETENTION_DEFAULTS.sessionsAfterEndDays})
               limit ${PURGE_BATCH})`.execute(trx);
          return Number(result.numAffectedRows ?? 0n);
        });
        purged += deleted;
        if (deleted < PURGE_BATCH) return { purged };
      }
    },
  };
}

/** Partner statuses that block login (doc 18 PRT-01 behaviour 4). */
const LOGIN_BLOCKING = new Set(["inactive", "terminated"]);

/**
 * Revokes sessions when a user is disabled or anonymised (the DB trigger already did in the same
 * transaction; this is idempotent) and when a partner's login becomes blocked.
 */
export function subscribeSessionHandlers(events: Events, sessions: Sessions, enricher?: PrincipalEnricher): void {
  events.subscribe("UserDisabled", "IAM-04.revoke", async (event, _id, ctx) => {
    await ctx.withTransaction((trx) => sessions.revokeAllForUser(trx, event.userId, "user_disabled"));
  });
  events.subscribe("UserAnonymised", "IAM-04.revoke", async (event, _id, ctx) => {
    await ctx.withTransaction((trx) => sessions.revokeAllForUser(trx, event.userId, "user_disabled"));
  });
  events.subscribe("PartnerStatusChanged", "IAM-04.revoke", async (event, _id, ctx) => {
    if (!LOGIN_BLOCKING.has(event.to) || enricher?.usersOfPartner === undefined) return;
    const userIds = await enricher.usersOfPartner(event.partnerId);
    await ctx.withTransaction(async (trx) => {
      for (const userId of userIds) await sessions.revokeAllForUser(trx, userId, "admin");
    });
  });
}
