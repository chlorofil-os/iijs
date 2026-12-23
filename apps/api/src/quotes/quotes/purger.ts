/** QUO-02: forgets who a quote was for. The insured's name and registration number go after two years; the quote stays. */
import { sql } from "kysely";
import type { Database } from "../../platform/db/index.js";
import { RETENTION_DEFAULTS } from "../../platform/housekeeping/index.js";
import type { Purger } from "../../platform/housekeeping/index.js";

export function quoteSubjectsPurger(db: Database): Purger {
  return {
    name: "quotes.subjects",
    schedule: "20 3 * * *",
    run: (now) =>
      db.withTransaction({ kind: "system" }, async (trx) => {
        const result = await sql`delete from quotes.subjects s using quotes.quotes q where q.quote_id = s.quote_id
          and q.created_at < ${now.toISOString()}::timestamptz - make_interval(years => ${RETENTION_DEFAULTS.quoteSubjectsYears})`.execute(trx);
        return { purged: Number(result.numAffectedRows ?? 0n) };
      }),
  };
}
