/** Payouts: made by one person and approved by another. The payment is made in another system; its reference settles the payout. */
import { useState } from "react";
import { formatAmount, formatDate } from "../../locale";
import { t } from "../../strings";
import { Button, Chip, DataTable, fieldErrors, Loading, Notice, ProblemBanner, Section, SelectField, TextField, type Tone, useAction, useLoad } from "../common";
import { actOnPayout, createPayout, getPayout, listPayouts, partnerByCode, type PayoutDetail, type PayoutRow, type PayoutStatus, invoiceUrl, worksheetUrl } from "./api";
import { Facts, options, Pages, PartnerFilter, ReasonDialog, useRead, word } from "./parts";

const TONES: Readonly<Record<PayoutStatus, Tone>> = { draft: "neutral", approved: "warning", paid: "success", reconciled: "success", failed: "danger", reversed: "danger", cancelled: "neutral" };
const STATUSES: readonly PayoutStatus[] = ["draft", "approved", "paid", "cancelled"];

export function NewPayout({ onDone }: { onDone: (payout: PayoutRow) => void }) {
  const [form, setForm] = useState({ code: "", from: "", to: "" });
  const [unknown, setUnknown] = useState(false);
  const action = useAction();
  const save = async () => {
    setUnknown(false);
    const made = await action.run(async () => {
      const partner = await partnerByCode(form.code);
      if (partner === undefined) {
        setUnknown(true);
        return undefined;
      }
      return createPayout({ partner_id: partner.partner_id, period_from: form.from.trim(), period_to: form.to.trim() });
    });
    if (made !== undefined) onDone(made);
  };
  return (
    <Section title={t("payouts.new")}>
      <TextField label={t("policies.partnerCode")} value={form.code} onChange={(code) => setForm({ ...form, code })} errors={unknown ? [t("partners.none")] : []} />
      <TextField label={t("payouts.from")} value={form.from} onChange={(from) => setForm({ ...form, from })} errors={fieldErrors(action.error, "period_from")} />
      <TextField label={t("payouts.to")} value={form.to} onChange={(to) => setForm({ ...form, to })} errors={fieldErrors(action.error, "period_to")} />
      <ProblemBanner error={action.error} />
      <Button variant="primary" disabled={action.pending || Object.values(form).some((value) => value.trim() === "")} onClick={() => void save()}>{t("payouts.create")}</Button>
    </Section>
  );
}

/** The one thing calc takes from the system that pays: the reference and date of the payment. */
function Reference({ payout, onDone }: { payout: PayoutDetail; onDone: (warnings: readonly string[]) => void }) {
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState("");
  const action = useAction();
  const save = async () => {
    const done = await action.run(() => actOnPayout(payout.batch_id, "reference", { reference: reference.trim(), paid_on: paidOn.trim() }));
    if (done !== undefined) onDone(done.warnings ?? []);
  };
  return (
    <Section title={t("payouts.settle")}>
      <p className="text-sm text-muted-foreground">{t("payouts.settleHint")}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={t("payouts.reference")} value={reference} onChange={setReference} errors={fieldErrors(action.error, "reference")} />
        <TextField label={t("payouts.paidOn")} value={paidOn} onChange={setPaidOn} errors={fieldErrors(action.error, "paid_on")} />
      </div>
      <ProblemBanner error={action.error} />
      <Button variant="primary" disabled={action.pending || reference.trim() === "" || paidOn.trim() === ""} onClick={() => void save()}>{t("payouts.saveReference")}</Button>
    </Section>
  );
}

export function PayoutPage({ payoutId, userId, isFinance, onRead }: { payoutId: string; userId: string; isFinance: boolean; onRead: (payout: PayoutRow) => void }) {
  const [state, reload] = useLoad((signal) => getPayout(payoutId, signal), payoutId);
  useRead(state, onRead);
  const [asking, setAsking] = useState<"clear-reference" | "cancel" | undefined>();
  const [warning, setWarning] = useState(false);
  const [message, setMessage] = useState<string | undefined>();
  const action = useAction();
  if (state.status === "loading") return <Loading />;
  if (state.status === "error") return <ProblemBanner error={state.error} />;
  const payout = state.data;
  const { status } = payout;
  const approve = async () => {
    if ((await action.run(() => actOnPayout(payoutId, "approve"))) !== undefined) reload();
  };
  const open = () => action.run(async () => {
    const url = await invoiceUrl(payoutId);
    setMessage(url === undefined ? t("payouts.documentWaiting") : undefined);
    if (url !== undefined) window.open(url, "_blank", "noopener");
  });
  const mine = payout.created_by_user_id === userId;
  const button = (label: string, onClick: () => void, primary = false) => <Button key={label} variant={primary ? "primary" : "secondary"} disabled={action.pending} onClick={onClick}>{label}</Button>;
  return (
    <div className="space-y-4">
      {message === undefined ? null : <Notice>{message}</Notice>}
      {warning ? <Notice tone="warning">{t("payouts.referenceElsewhere")}</Notice> : null}
      {status === "draft" && mine ? <Notice>{t("payouts.otherApproves")}</Notice> : null}
      <ProblemBanner error={action.error} />
      <Section title={`${payout.partner_code ?? ""} · ${formatDate(payout.period_start_on)} – ${formatDate(payout.period_end_on)}`} actions={isFinance ? (
        <>
          {status === "draft" && !mine ? button(t("payouts.approve"), () => void approve(), true) : null}
          {status === "draft" ? button(t("payouts.cancel"), () => setAsking("cancel")) : null}
          {payout.invoice_number === null ? null : button(t("payouts.openDocument"), () => void open())}
          {status === "paid" || status === "reconciled" ? button(t("payouts.clear-reference"), () => setAsking("clear-reference")) : null}
        </>
      ) : undefined}>
        <Chip label={word("payouts.status", status)} tone={TONES[status]} />
        <Facts rows={[[t("payouts.total"), formatAmount(payout.total_payable_amount)], [t("payouts.document"), payout.invoice_number], [t("payouts.reference"), payout.reference], [t("payouts.paidOn"), payout.paid_on === null ? null : formatDate(payout.paid_on)]]} />
      </Section>
      {status === "approved" && isFinance ? <Reference payout={payout} onDone={(warnings) => {
        setWarning(warnings.length > 0);
        reload();
      }} /> : null}
      <Section title={t("payouts.items")} actions={isFinance ? <a className="inline-flex min-h-10 items-center rounded-md border border-input px-3 text-sm hover:bg-muted" href={worksheetUrl(payoutId)} download>{t("payouts.worksheet")}</a> : undefined}>
        <DataTable<PayoutDetail["items"][number]> rows={payout.items} rowKey={(row) => row.entry_id} empty={t("commission.none")} columns={[
          { key: "kind", label: t("commission.kind"), render: (row) => word("commission.kind", row.entry_kind) },
          { key: "posted", label: t("commission.posted"), render: (row) => formatDate(row.posted_on) },
          { key: "amount", label: t("commission.amount"), align: "right", render: (row) => formatAmount(row.commission_amount) },
          { key: "tds", label: t("commission.tds"), align: "right", render: (row) => formatAmount(row.tds_amount) },
          { key: "payable", label: t("commission.payable"), align: "right", render: (row) => formatAmount(row.payable_amount) },
        ]} />
      </Section>
      {asking === undefined ? null : (
        <ReasonDialog title={t(`payouts.${asking}`)} confirm={t(`payouts.${asking}`)} onClose={() => setAsking(undefined)}
          body={t(asking === "cancel" ? "payouts.cancelBody" : "payouts.clearBody")}
          work={async (reason) => {
            await actOnPayout(payoutId, asking, { reason });
            reload();
          }} />
      )}
    </div>
  );
}

export function Payouts({ onOpen, onNew }: { onOpen: (row: PayoutRow) => void; onNew: () => void }) {
  const [status, setStatus] = useState<PayoutStatus | "">("");
  const [pages, setPages] = useState<readonly (string | undefined)[]>([undefined]);
  const [partner, setPartner] = useState<string | undefined>();
  const after = pages[pages.length - 1];
  const [list] = useLoad((signal) => listPayouts(status, partner, after, signal), `${status}:${partner ?? ""}:${after ?? ""}`);
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t("payouts.intro")}</p>
      <div className="flex flex-wrap items-end gap-2">
        <PartnerFilter onChange={(id) => {
          setPages([undefined]);
          setPartner(id);
        }} />
        <SelectField<PayoutStatus | ""> label={t("partners.status")} value={status} options={[{ value: "", label: t("console.any") }, ...options("payouts.status", STATUSES)]} onChange={(value) => {
          setPages([undefined]);
          setStatus(value);
        }} />
        <Button variant="primary" onClick={onNew}>{t("payouts.new")}</Button>
      </div>
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <>
          <DataTable<PayoutRow> rows={list.data.data} rowKey={(row) => row.batch_id} empty={t("payouts.none")} columns={[
            { key: "partner", label: t("policies.partner"), render: (row) => row.partner_code },
            { key: "period", label: t("policies.period"), render: (row) => `${formatDate(row.period_start_on)} – ${formatDate(row.period_end_on)}` },
            { key: "total", label: t("payouts.total"), align: "right", render: (row) => formatAmount(row.total_payable_amount) },
            { key: "document", label: t("payouts.document"), render: (row) => row.invoice_number ?? "–" },
            { key: "status", label: t("partners.status"), render: (row) => <Chip label={word("payouts.status", row.status)} tone={TONES[row.status]} /> },
            { key: "open", label: t("common.actions"), render: (row) => <Button variant="ghost" onClick={() => onOpen(row)}>{t("partners.open")}</Button> },
          ]} />
          <Pages pages={pages} next={list.data.meta?.next} onChange={setPages} />
        </>
      ) : null}
    </div>
  );
}
