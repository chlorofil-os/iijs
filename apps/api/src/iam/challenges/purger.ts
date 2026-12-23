/**
 * IAM-05 challenges, retention (specs/16 "## IAM-05" behaviour 9): rows go 24 hours after their
 * expiry; a link that reached a user and was never used is recorded as `magic_link_expired`.
 */
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import type { Database } from "../../platform/db/index.js";
import { RETENTION_DEFAULTS } from "../../platform/housekeeping/index.js";
import type { Purger } from "../../platform/housekeeping/index.js";

/** Rows per transaction (confirm: batch size). */
const PURGE_BATCH = 1000;

export function challengesPurger(db: Database): Purger {
  return {
    name: "iam.challenges",
    schedule: "37 * * * *",
    async run() {
      let purged = 0;
      for (;;) {
        const deleted = await db.withTransaction({ kind: "system" }, async (trx) => {
          const rows = await sql<{ challenge_id: string; purpose: string; unused_link: boolean }>`
            delete from iam.challenges where challenge_id in (
              select challenge_id from iam.challenges
               where expires_at < now() - make_interval(hours => ${RETENTION_DEFAULTS.challengesAfterExpiryHours})
               limit ${PURGE_BATCH})
            returning challenge_id, purpose,
              (delivery_method = 'magic_link' and consumed_at is null and user_id is not null) as unused_link`.execute(trx);
          for (const row of rows.rows) {
            if (!row.unused_link) continue;
            await audit(trx, { action: "magic_link_expired", entityType: "challenge", entityId: row.challenge_id, metadata: { purpose: row.purpose } });
          }
          return rows.rows.length;
        });
        purged += deleted;
        if (deleted < PURGE_BATCH) return { purged };
      }
    },
  };
}
