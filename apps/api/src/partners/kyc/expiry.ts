/** PRT-02 `kyc.licence-expiry`: every morning, ends the authority of a lapsed licence and reminds partners before it does. */
import { sql } from "kysely";
import { z } from "zod";
import type { Db } from "../../platform/db/index.js";
import { DEFAULT_RETRY, deadLetterOf, type Jobs, type QueueDef } from "../../platform/jobs/index.js";
import type { Notify } from "../../platform/notify/index.js";
import type { Kyc } from "./service.js";

/** Days before the expiry on which the partner is reminded. */
export const REMINDER_DAYS: readonly number[] = [60, 30, 7, 0];

interface Lapsing {
  partner_id: string;
  user_id: string;
  days_left: number | null;
  authorised: boolean;
  held_lapsed: boolean;
}

export function defineLicenceExpiry(deps: { jobs: Jobs; kyc: Kyc; notify: Pick<Notify, "notify"> }): QueueDef<Record<string, never>> {
  const queue = deps.jobs.defineQueue<Record<string, never>>({
    name: "kyc.licence-expiry",
    schema: z.strictObject({}) as z.ZodType<Record<string, never>>,
    retryLimit: DEFAULT_RETRY.retryLimit,
    retryBackoff: true,
    deadLetter: deadLetterOf("kyc.licence-expiry"),
    async handler(_payload, ctx) {
      const due = await ctx.withTransaction(async (trx: Db) => (await sql<Lapsing>`
        select k.partner_id, p.user_id, p.is_solicitation_authorised as authorised,
               coalesce(k.held_licence_expires_on < (now() at time zone 'Asia/Kolkata')::date, false) as held_lapsed,
               (k.licence_expires_on - (now() at time zone 'Asia/Kolkata')::date)::int as days_left
          from partners.kyc k join partners.partners p using (partner_id)
         where p.status <> 'terminated' and (
               k.licence_expires_on <= (now() at time zone 'Asia/Kolkata')::date + ${Math.max(...REMINDER_DAYS)}::int
               or k.held_licence_expires_on < (now() at time zone 'Asia/Kolkata')::date)`.execute(trx)).rows);
      for (const partner of due) {
        // The authority ends with the licence, or with the old licence a renewal waiting for its check stood on (OQ-83).
        const ended = partner.authorised && ((partner.days_left !== null && partner.days_left < 0) || partner.held_lapsed);
        if (!ended && (partner.days_left === null || !REMINDER_DAYS.includes(partner.days_left))) continue;
        await ctx.withTransaction(async (trx) => {
          if (ended) {
            const held = { ...(await deps.kyc.kycGates(trx, partner.partner_id)), authority_to_solicit: true };
            await deps.kyc.settle(trx, partner.partner_id, held);
          } else {
            await deps.notify.notify(trx, { userId: partner.user_id, kind: "licence_expiring", vars: { days: String(partner.days_left ?? 0) } });
          }
        });
      }
      ctx.logger.info("licence expiry checked", { due: due.length });
    },
  });
  deps.jobs.schedule("kyc.licence-expiry", "10 6 * * *", queue, {});
  return queue;
}
