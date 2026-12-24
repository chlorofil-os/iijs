/**
 * POL-05 renewals (specs/18 "## POL-05"): reminds the partner of the policies that end soon. One job a day looks at the policies
 * as they are that morning, so an edited end date, a cancellation or a changed setting needs no rescheduling. A reminder day
 * on which no worker ran is made up for on the next days, up to LATE_DAYS. Each message is noted in the audit log in the same
 * transaction, and a policy noted since its latest reminder day is skipped, so neither a day that runs twice nor a late day
 * sends one twice.
 */
import { sql } from "kysely";
import { z } from "zod";
import { audit, wasAudited } from "../../platform/audit/index.js";
import { moduleEnabled } from "../../platform/authz/index.js";
import { DEFAULT_RETRY, deadLetterOf, type Jobs, type QueueDef } from "../../platform/jobs/index.js";
import type { Notify } from "../../platform/notify/index.js";
import type { Partners } from "../../partners/partners/index.js";
import type { Booking } from "../booking/index.js";

/** How many days after its day a reminder still goes out, for a day on which no worker ran. (confirm, OQ-78) */
const LATE_DAYS = 3;

export { LOST_REASONS, renewalRoutes } from "./tracker.js";

export interface RenewalsDeps {
  jobs: Jobs;
  booking: Booking;
  partners: Partners;
  notify: Pick<Notify, "notify">;
  reminders: () => Promise<{ enabled: boolean; days_before: number[] }>;
}

export function defineRenewals({ jobs, booking, partners, notify, reminders }: RenewalsDeps): QueueDef<Record<string, never>> {
  const queue = jobs.defineQueue<Record<string, never>>({
    name: "renewals.remind", schema: z.strictObject({}) as z.ZodType<Record<string, never>>, retryLimit: DEFAULT_RETRY.retryLimit, retryBackoff: true, deadLetter: deadLetterOf("renewals.remind"),
    async handler(_payload, ctx) {
      const { enabled, days_before: days } = await reminders();
      if (!enabled) return;
      const sent = await ctx.withTransaction(async (trx) => {
        if (!(await moduleEnabled(trx, "renewals"))) return 0;
        await sql`select pg_advisory_xact_lock(hashtext('renewals.remind'))`.execute(trx);
        const due = await booking.endingIn(trx, days, LATE_DAYS);
        let count = 0;
        for (const policy of due) {
          // Sent since the start (IST) of its latest reminder day: that day is done, whether it ran on time or late.
          if (policy.reminder_on === null || await wasAudited(trx, "renewal_reminded", "policy", policy.policy_id, new Date(`${policy.reminder_on}T00:00:00+05:30`))) continue;
          const { userId } = await partners.getPartner(trx, policy.partner_id);
          await notify.notify(trx, { userId, kind: "renewal_reminder", vars: { policy_reference: policy.insurer_policy_number, due_on: policy.policy_end_on } });
          await audit(trx, { action: "renewal_reminded", entityType: "policy", entityId: policy.policy_id, metadata: { due_on: policy.policy_end_on } });
          count += 1;
        }
        return count;
      });
      ctx.logger.info("renewal reminders queued", { policies: sent });
    },
  });
  jobs.schedule("renewals.remind", "0 9 * * *", queue, {});
  return queue;
}
