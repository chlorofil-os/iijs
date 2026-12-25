/**
 * WEB-07 desk: the `statement` card's views. The tile is the cached summary alone. The full view reads whose statement it is
 * (the partner signed in, the first time), the statement for the period (totals, payments, PDF/XLSX/CSV downloads) and the
 * commission entries behind it a page at a time, and stores the totals it read through the pure `refresh` action. A refusal
 * (403/404) shows "not available" and leaves the card's last cache as it was (specs/19 "## WEB-07" Errors).
 */
import { type FullContext, isRefusal } from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { api } from "../../api-client";
import { getMe } from "../../auth-ui";
import { t } from "../../strings";
import { isForbidden, Loading, Notice, ProblemBanner, SummaryThumbnail, useLoad } from "../../views/common";
import { Ledger, type StatementAnswer, StatementSection } from "../../views/operations";
import type { StatementRead } from "./actions";
import type { StatementData, StatementPeriod } from "./data";

/** What `refresh` is called with for a statement read; the clock is read here, never in the action. */
export function readOf(partnerId: string, period: StatementPeriod, answer: StatementAnswer, now: Date = new Date()): StatementRead {
  const { payable_amount, tds_amount, gst_amount } = answer.totals;
  return { partnerId, from: period.from, to: period.to, commissionPayable: payable_amount, tds: tds_amount, gst: gst_amount, fetchedAt: now.toISOString() };
}

/** Stores a read unless it says what the card already holds. */
function keep(ctx: FullContext<StatementData>, read: StatementRead): void {
  const { partnerId, period, cached } = ctx.data;
  if (ctx.readOnly) return;
  if (partnerId === read.partnerId && period.from === read.from && period.to === read.to && cached?.commissionPayable === read.commissionPayable && cached.tds === read.tds && cached.gst === read.gst) return;
  const result = ctx.callAction("refresh", read);
  if (isRefusal(result)) console.warn("calc-v2: the statement's totals were not stored.", result.reason);
}

interface Who {
  readonly partnerId: string | null;
  readonly commissions: boolean;
}

export function StatementView({ ctx }: { ctx: FullContext<StatementData> }) {
  const held = ctx.data.partnerId;
  const [who] = useLoad(async (signal): Promise<Who> => {
    const [me, { data }] = await Promise.all([held === "" ? getMe(signal) : Promise.resolve(undefined), api.get("/me/capabilities", { signal })]);
    return { partnerId: held === "" ? (me?.partner_id ?? null) : held, commissions: data.modules.includes("commissions") };
  }, "who"); // once per open: the partner it learns is the one `refresh` then stores
  if (who.status === "loading") return <Loading />;
  if (who.status === "error") return <div className="p-4">{isForbidden(who.error) ? <Notice tone="warning">{t("statement.notAvailable")}</Notice> : <ProblemBanner error={who.error} />}</div>;
  if (!who.data.commissions) return <div className="p-4"><Notice tone="warning">{t("console.moduleOff")}</Notice></div>;
  const partnerId = who.data.partnerId;
  if (partnerId === null) return <div className="p-4"><Notice tone="warning">{t("statement.notAvailable")}</Notice></div>;
  const { period } = ctx.data;
  return (
    <div className="space-y-4 p-4">
      <StatementSection partnerId={partnerId} {...(period.from === "" ? {} : { initial: period })} onRead={(read, answer) => keep(ctx, readOf(partnerId, read, answer))} />
      <Ledger isFinance={false} />
    </div>
  );
}

export const statementThumbnail = fromReact(SummaryThumbnail);
export const statementFull = fromReact(StatementView);
