// WEB-05 quoting: the `book` card's views. The full view is the agent's start: the tariff status,
// New quote (the quick path, doc 13 §5), New client and Compare insurers, the saved quotes of the
// domain store, the quotes saved this month, then everything in the book as the shell's grid.
import { useState } from "react";
import { isRefusal, type FullContext } from "@chlorofil-os/core";
import { fromReact, useLayoutMount } from "@chlorofil-os/react";
import { t } from "../../../strings";
import { canCalculate, POLICY_TYPE } from "../access";
import { useBundleStatus } from "../calculator/hooks";
import { TariffBadge } from "../calculator/pickers";
import { CLIENT_TYPE } from "../client";
import { COMPARISON_TYPE } from "../comparison";
import { AddChild, BUTTON_CLASS, ChildGrid } from "../parts";
import { QUOTE_TYPE } from "../quote";
import { ContainerTile } from "../tile";
import type { BookData } from "./data";
import { History } from "./History";

/**
 * The month fact a quote saved at `at` carries (`period.YYYY-MM`, written by the quote's summary
 * from its `verifiedAt`). The month is the UTC one, as `verifiedAt` is an ISO timestamp.
 * (confirm: a month boundary in UTC, not Asia/Kolkata, so a quote saved before 05:30 IST on the
 * 1st counts in the previous month.)
 */
function monthFact(at: Date): string {
  return `period.${at.toISOString().slice(0, 7)}`;
}

/**
 * The quotes in the book saved this month, newest first, as the shell's list (a query source:
 * every quote under the book, in clients, vehicles and comparisons too; bins and templates are
 * skipped by the framework). An empty month shows the book's empty state.
 */
function ThisMonth({ ctx }: { ctx: FullContext<BookData> }) {
  const ref = useLayoutMount(ctx, {
    source: {
      types: [QUOTE_TYPE],
      where: [{ fact: monthFact(new Date()), op: "exists" }],
      sort: [{ meta: "updatedAt", dir: "desc" }],
    },
    layout: "list",
  });
  return (
    <section className="space-y-2" aria-label={t("book.thisMonthTitle")}>
      <h2 className="text-base font-semibold">{t("book.thisMonthTitle")}</h2>
      <div ref={ref} className="min-h-0" />
    </section>
  );
}

function BookView({ ctx }: { ctx: FullContext<BookData> }) {
  const tariff = useBundleStatus();
  const [history, setHistory] = useState(false);
  const [thisMonth, setThisMonth] = useState(false);
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4">
      {canCalculate() ? <TariffBadge status={tariff} /> : <p role="status">{t("book.unavailable")}</p>}
      <div className="flex flex-wrap gap-2">
        <AddChild ctx={ctx} type={QUOTE_TYPE} open primary>
          {t("book.newQuote")}
        </AddChild>
        <AddChild ctx={ctx} type={CLIENT_TYPE} open>
          {t("book.newClient")}
        </AddChild>
        <AddChild ctx={ctx} type={COMPARISON_TYPE} open>
          {t("book.newComparison")}
        </AddChild>
        <button type="button" className={BUTTON_CLASS} aria-expanded={history} onClick={() => setHistory(!history)}>{t("history.title")}</button>
        <button type="button" className={BUTTON_CLASS} aria-expanded={thisMonth} onClick={() => setThisMonth(!thisMonth)}>{t("book.thisMonth")}</button>
      </div>
      {history && <History confirm={ctx.confirm} onBook={(from) => {
        const made = ctx.addChild(POLICY_TYPE, { id: "", name: "", text: "", status: "", from });
        if (isRefusal(made)) ctx.notify({ level: "error", text: made.reason });
        else ctx.navigate(made);
      }} />}
      {thisMonth && <ThisMonth ctx={ctx} />}
      <ChildGrid ctx={ctx} />
    </div>
  );
}

export const bookThumbnail = fromReact(ContainerTile);
export const bookFull = fromReact(BookView);
