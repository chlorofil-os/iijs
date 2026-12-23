/** IAM-08 totp-recovery, retention: enrolments nobody confirmed go after their hour. */
import { sql } from "kysely";
import type { Database } from "../../platform/db/index.js";
import type { Purger } from "../../platform/housekeeping/index.js";
import { ENROLMENT_MINUTES } from "./service.js";

export function totpEnrolmentsPurger(db: Database): Purger {
  return {
    name: "iam.totp_enrolments",
    schedule: "47 * * * *",
    run: () =>
      db.withTransaction({ kind: "system" }, async (trx) => {
        const result = await sql`delete from iam.totp_enrolments where created_at < now() - make_interval(mins => ${ENROLMENT_MINUTES})`.execute(trx);
        return { purged: Number(result.numAffectedRows ?? 0n) };
      }),
  };
}
