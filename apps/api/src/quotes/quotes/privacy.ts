/**
 * QUO-02 quotes, the IAM-10 ports (specs/17 "## QUO-02" behaviour 10; doc 14 §6). `Anonymiser`: the user's
 * `quotes.subjects` rows (insured name, registration number) are deleted in the caller's transaction; the quote rows
 * stay, they hold no PII. `DataExporter`: the user's quotes with their subjects.
 */
import { sql } from "kysely";
import type { Anonymiser, DataExporter } from "../../iam/privacy/index.js";
import { audit } from "../../platform/audit/index.js";
import type { Database } from "../../platform/db/index.js";
import { formatInstant } from "../../platform/http/index.js";

export function quoteAnonymiser(): Anonymiser {
  return {
    name: "quotes",
    async anonymise(trx, userId) {
      const result = await sql`delete from quotes.subjects s using quotes.quotes q where q.quote_id = s.quote_id and q.owner_user_id = ${userId}`.execute(trx);
      const deleted = Number(result.numAffectedRows ?? 0n);
      if (deleted > 0) await audit(trx, { action: "quote_subjects_deleted", entityType: "user", entityId: userId, metadata: { request_kind: "erasure", rows: deleted } });
      // Nothing of the user is kept: the quotes left hold no personal data.
      return { retained: [] };
    },
  };
}

/** Read as the system actor and limited to the quotes `userId` owns. */
export function quoteExporter(db: Database): DataExporter {
  return {
    name: "quotes",
    export: (userId) =>
      db.withTransaction({ kind: "system" }, async (trx) => {
        const rows = await trx.selectFrom("quotes.quotes as q").leftJoin("quotes.subjects as s", "s.quote_id", "q.quote_id")
          .select(["q.quote_id", "q.created_at", "q.pricing_on", "q.vehicle_class_code", "q.cover_type", "q.insurer_id", "q.net_premium_amount",
            "q.gst_total_amount", "q.final_premium_amount", "q.hidden_at", "s.insured_name", "s.vehicle_registration_number"])
          .where("q.owner_user_id", "=", userId).orderBy("q.quote_id").execute();
        return {
          quotes: rows.map((row) => ({
            ...row, created_at: formatInstant(new Date(row.created_at)), hidden_at: row.hidden_at === null ? null : formatInstant(new Date(row.hidden_at)),
          })),
        };
      }),
  };
}
