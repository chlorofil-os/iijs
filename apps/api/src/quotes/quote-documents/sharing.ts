/**
 * QUO-03 share links: a secret that opens the PDF of one quote without a sign-in, for a limited time and until it is withdrawn.
 * Only its hash is stored, and the link carries it behind `#`, so it stays out of server logs and referrers. The settings say how
 * long a link lasts; a maximum lowered later also ends the links made before.
 */
import { sql } from "kysely";
import type { Crypto } from "../../platform/crypto/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import type { Purger } from "../../platform/housekeeping/index.js";
import { formatInstant, problem } from "../../platform/http/index.js";

/** The page of the web app that a shared link opens. */
export const SHARED_PATH = "/quotes/shared";
export type ShareChannel = "whatsapp" | "email" | "link";
export interface ShareLimits {
  default_days: number;
  max_days: number;
}

/** `open` counts an opening and names the quote; it gives nothing for a link that is unknown, over or withdrawn. */
export function createSharing(crypto: Pick<Crypto, "randomToken" | "sha256">, publicOrigin: string) {
  return {
    async create(tx: Db, input: { quoteId: string; userId: string; channel: ShareChannel; days: number | undefined }, limits: ShareLimits): Promise<{ url: string; expiresAt: string }> {
      const days = input.days ?? limits.default_days;
      if (days > limits.max_days) throw problem("validation_failed", { errors: { expires_in_days: [`At most ${String(limits.max_days)} days`] } });
      const token = crypto.randomToken(32);
      const row = await tx.insertInto("quotes.share_links").values({ quote_id: input.quoteId, token_hash: crypto.sha256(token), channel: input.channel, created_by_user_id: input.userId,
        expires_at: sql<string>`now() + make_interval(days => ${days})` }).returning("expires_at").executeTakeFirstOrThrow();
      const url = new URL(SHARED_PATH, publicOrigin);
      url.hash = `t=${token}`;
      return { url: url.href, expiresAt: formatInstant(new Date(row.expires_at)) };
    },

    async open(tx: Db, token: string, limits: ShareLimits): Promise<{ quoteId: string; shareLinkId: string } | undefined> {
      const row = await tx.updateTable("quotes.share_links").set({ opened_count: sql<number>`opened_count + 1`, last_opened_at: sql<string>`now()` })
        .where("token_hash", "=", crypto.sha256(token)).where("revoked_at", "is", null)
        .where(sql<boolean>`least(expires_at, created_at + make_interval(days => ${limits.max_days})) > now()`).returning(["quote_id", "share_link_id"]).executeTakeFirst();
      return row && { quoteId: row.quote_id, shareLinkId: row.share_link_id };
    },

    async live(tx: Db, quoteId: string, limits: ShareLimits) {
      const until = sql<string>`least(expires_at, created_at + make_interval(days => ${limits.max_days}))`;
      const rows = await tx.selectFrom("quotes.share_links").select(["share_link_id", "channel", "created_at", until.as("ends_at"), "opened_count"]).where("quote_id", "=", quoteId)
        .where("revoked_at", "is", null).where(sql<boolean>`${until} > now()`).orderBy("created_at", "desc").limit(100).execute();
      return rows.map((row) => ({ id: row.share_link_id, channel: row.channel, created_at: formatInstant(new Date(row.created_at)), expires_at: formatInstant(new Date(row.ends_at)), opened_count: row.opened_count }));
    },

    async revokeAll(tx: Db, quoteId: string): Promise<void> {
      await tx.updateTable("quotes.share_links").set({ revoked_at: sql<string>`now()` }).where("quote_id", "=", quoteId).where("revoked_at", "is", null).execute();
    },

    async revoke(tx: Db, quoteId: string, shareLinkId: string): Promise<boolean> {
      const row = await tx.updateTable("quotes.share_links").set({ revoked_at: sql<string>`now()` }).where("share_link_id", "=", shareLinkId).where("quote_id", "=", quoteId).where("revoked_at", "is", null).returning("share_link_id").executeTakeFirst();
      return row !== undefined;
    },
  };
}

/** Removes links ninety days after their end. */
export function shareLinksPurger(db: Database): Purger {
  return { name: "quotes.share_links", schedule: "20 3 * * *", run: () => db.withTransaction({ kind: "system" }, async (tx) => {
    const gone = await tx.deleteFrom("quotes.share_links").where("expires_at", "<", sql<string>`now() - interval '90 days'`).executeTakeFirst();
    return { purged: Number(gone.numDeletedRows) };
  }) };
}
