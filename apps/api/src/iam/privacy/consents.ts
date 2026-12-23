// IAM-10 privacy, the consent log (specs/16 "## IAM-10" behaviour 1; doc 05 §2 `iam.consents`;
// doc 08 §4). Append-only except withdrawal: a consent is a new row tied to the notice version
// shown, withdrawal sets `withdrawn_at`, and no row is edited otherwise or deleted (the triggers of
// 0002 refuse the rest). Every function runs in the caller's transaction, so the row and its audit
// row commit together (doc 14 §2 rule 5); RLS (0010) limits a partner or agent actor to their own rows.
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import type { Db } from "../../platform/db/index.js";

/** One consent as the export shows it (doc 06 field names are the column names here). */
export interface ConsentJson {
  consent_id: string;
  purpose: string;
  notice_version: string;
  granted_at: string;
  withdrawn_at: string | null;
}

const ISO_UTC = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';

function iso(column: string) {
  return sql<string | null>`to_char(${sql.ref(column)} at time zone 'UTC', ${ISO_UTC})`;
}

/**
 * Records that `userId` consented to `purpose` under the privacy notice `noticeVersion` (the
 * caller reads it from the `notice_version` setting). A consent already in force for the same
 * purpose and notice version is not recorded twice (confirm: the specs do not say whether a repeat
 * is a new row). A malformed purpose is refused by `ck_consents_purpose`.
 */
export async function recordConsent(trx: Db, userId: string, purpose: string, noticeVersion: string): Promise<void> {
  const version = noticeVersion.trim();
  if (version === "") throw new TypeError("recordConsent: notice version is empty");
  const inForce = await trx
    .selectFrom("iam.consents")
    .select("consent_id")
    .where("user_id", "=", userId)
    .where("purpose", "=", purpose)
    .where("notice_version", "=", version)
    .where("withdrawn_at", "is", null)
    .executeTakeFirst();
  if (inForce !== undefined) return;
  await trx.insertInto("iam.consents").values({ user_id: userId, purpose, notice_version: version }).execute();
  await audit(trx, { action: "consent_granted", entityType: "user", entityId: userId, metadata: { purpose, notice_version: version } });
}

/** Withdraws every consent of `userId` to `purpose` still in force; nothing else of the row changes. */
export async function withdrawConsent(trx: Db, userId: string, purpose: string): Promise<void> {
  const withdrawn = await trx
    .updateTable("iam.consents")
    .set({ withdrawn_at: sql<string>`now()` })
    .where("user_id", "=", userId)
    .where("purpose", "=", purpose)
    .where("withdrawn_at", "is", null)
    .returning("consent_id")
    .execute();
  if (withdrawn.length === 0) return;
  await audit(trx, { action: "consent_withdrawn", entityType: "user", entityId: userId, metadata: { purpose } });
}

/** The whole consent history of `userId`, oldest first (for the export). */
export async function consentsOf(trx: Db, userId: string): Promise<ConsentJson[]> {
  const rows = await trx
    .selectFrom("iam.consents")
    .select(["consent_id", "purpose", "notice_version", iso("granted_at").as("granted_at"), iso("withdrawn_at").as("withdrawn_at")])
    .where("user_id", "=", userId)
    .orderBy("consent_id")
    .execute();
  return rows.map((row) => ({ ...row, granted_at: row.granted_at ?? "" }));
}
