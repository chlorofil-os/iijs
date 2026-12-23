/** COM-04 the ledger follows the policy events, and a nightly sweep repairs what an event could not do: a rate, profile or rule entered later, or a change made while the module was off. */
import { z } from "zod";
import { MODULES, moduleEnabled } from "../../platform/authz/index.js";
import type { Events } from "../../platform/events/index.js";
import { DEFAULT_RETRY, deadLetterOf, type JobContext, type Jobs, type QueueDef } from "../../platform/jobs/index.js";
import type { Booking } from "../../policies/booking/index.js";
import type { CompanyTax, Entries, PostMode } from "./service.js";

/** How far back the sweep looks for a policy that was booked, changed or cancelled. */
export const CATCH_UP_DAYS = 120;
const MODULE: (typeof MODULES)[number] = "commissions";

export function subscribeCommission({ events, jobs, entries, booking, company }: { events: Events; jobs: Jobs; entries: Entries; booking: Booking; company: () => Promise<CompanyTax> }): QueueDef<Record<string, never>> {
  const settle = async (ctx: JobContext, policyId: string, reason: string, mode: PostMode = "event"): Promise<void> => {
    const tax = await company();
    await ctx.withTransaction(async (trx) => {
      if (await moduleEnabled(trx, MODULE)) await entries.settlePolicy(trx, policyId, tax, reason, mode);
    });
  };
  events.subscribe("PolicyBooked", "COM-04.accrue", (event, _id, ctx) => settle(ctx, event.policyId, "policy_booked"));
  events.subscribe("PolicyEdited", "COM-04.recompute", (event, _id, ctx) => settle(ctx, event.policyId, "policy_edited"));
  events.subscribe("PolicyCancelled", "COM-04.reverse", (event, _id, ctx) => settle(ctx, event.policyId, "policy_cancelled"));

  const queue = jobs.defineQueue<Record<string, never>>({
    name: "commission.catch-up",
    schema: z.strictObject({}) as z.ZodType<Record<string, never>>,
    retryLimit: DEFAULT_RETRY.retryLimit,
    retryBackoff: true,
    deadLetter: deadLetterOf("commission.catch-up"),
    async handler(_payload, ctx) {
      const since = new Date(Date.now() - CATCH_UP_DAYS * 86_400_000);
      const changed = await ctx.withTransaction(async (trx) => ((await moduleEnabled(trx, MODULE)) ? booking.changedSince(trx, since) : []));
      let failed = 0;
      for (const policyId of changed) {
        try {
          await settle(ctx, policyId, "catch_up", "sweep");
        } catch (error) {
          failed += 1;
          ctx.logger.error("commission not posted", { policy_id: policyId, error });
        }
      }
      ctx.logger.info("commission catch-up", { policies: changed.length, failed });
    },
  });
  jobs.schedule("commission.catch-up", "30 2 * * *", queue, {});
  return queue;
}
