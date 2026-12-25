/** The statement of one partner for a period: what was earned, deducted, paid and is still owed. */
import { useEffect, useRef, useState } from "react";
import { formatAmount, formatDate } from "../../locale";
import { t } from "../../strings";
import { type Period, PeriodPicker, type Preset, presetPeriod } from "../admin";
import { DataTable, isForbidden, Loading, Notice, ProblemBanner, Section, useLoad } from "../common";
import { isProblem } from "../../api-client";
import { getStatement, type StatementAnswer, statementUrl } from "./api";
import { Facts } from "./parts";

const LINK = "inline-flex min-h-10 items-center rounded-md border border-input px-3 text-sm hover:bg-muted";

/** `initial`: the period to start at (this financial year without); `onRead`: told each statement read (WEB-07 keeps its card's cache). */
export function StatementSection({ partnerId, initial, onRead }: { partnerId: string; initial?: Period; onRead?: (period: Period, answer: StatementAnswer) => void }) {
  const [preset, setPreset] = useState<Preset>(initial === undefined ? "this-fy" : "custom");
  const [period, setPeriod] = useState<Period>(() => initial ?? presetPeriod("this-fy"));
  const [state] = useLoad((signal) => getStatement(partnerId, period, signal), `${partnerId}:${period.from}:${period.to}`);
  const told = useRef(onRead);
  told.current = onRead;
  useEffect(() => {
    if (state.status === "ok") told.current?.(period, state.data);
  }, [state]);
  if (state.status === "error" && isProblem(state.error, "module_unavailable")) return null;
  if (state.status === "error" && (isForbidden(state.error) || (isProblem(state.error) && state.error.status === 404))) return <Notice tone="warning">{t("statement.notAvailable")}</Notice>;
  return (
    <Section title={t("statement.title")} actions={(["pdf", "xlsx", "csv"] as const).map((format) => <a key={format} className={LINK} href={statementUrl(partnerId, period, format)} download>{t(`statement.${format}`)}</a>)}>
      <PeriodPicker preset={preset} period={period} onChange={(nextPreset, nextPeriod) => {
        setPreset(nextPreset);
        setPeriod(nextPeriod);
      }} />
      {state.status === "loading" ? <Loading /> : null}
      {state.status === "error" ? <ProblemBanner error={state.error} /> : null}
      {state.status === "ok" ? (
        <>
          <Facts rows={[[t("commission.amount"), formatAmount(state.data.totals.commission_amount)], [t("commission.gst"), formatAmount(state.data.totals.gst_amount)], [t("commission.tds"), formatAmount(state.data.totals.tds_amount)],
            [t("commission.payable"), formatAmount(state.data.totals.payable_amount)], [t("statement.paid"), formatAmount(state.data.totals.paid_amount)], [t("statement.outstanding"), formatAmount(state.data.totals.outstanding_amount)],
            ...(state.data.totals.owed_again_amount === "0.00" ? [] : [[t("statement.owedAgain"), formatAmount(state.data.totals.owed_again_amount)] as const])]} />
          {state.data.payments.length === 0 ? <Notice>{t("statement.none")}</Notice> : (
            <DataTable<StatementAnswer["payments"][number]> rows={state.data.payments} rowKey={(row) => row.batch_id} empty={t("statement.none")} columns={[
              { key: "on", label: t("payouts.status.paid"), render: (row) => formatDate(row.paid_on) }, { key: "document", label: t("payouts.document"), render: (row) => row.invoice_number },
              { key: "utr", label: t("payouts.reference"), render: (row) => row.reference }, { key: "amount", label: t("payouts.total"), align: "right", render: (row) => formatAmount(row.paid_amount) },
            ]} />
          )}
        </>
      ) : null}
    </Section>
  );
}
