/** Renewals: the policies that end soon or have just ended, what became of them, and one renewal with its next steps. */
import { useState } from "react";
import { formatAmount, formatDate } from "../../locale";
import { t, tf } from "../../strings";
import type { RenewalChoices } from "../../types/quoting";
import { Button, Chip, DataTable, fieldErrors, Loading, ProblemBanner, Section, SelectField, TextField, type Tone, useAction, useLoad } from "../common";
import { actOnRenewal, getPolicy, getRenewal, listRenewals, LOST_REASONS, type LostReason, type PolicyDetail, type RenewalFilter, type RenewalRow, type RenewalState, type RenewalTotals, renewalTotals } from "./api";
import { Facts, options, Pages, PartnerFilter, useRead, word } from "./parts";

const TONES: Readonly<Record<RenewalState, Tone>> = { due: "warning", quoted: "info", renewed: "success", lost: "neutral" };
const STATES = ["open", "due", "quoted", "renewed", "lost"] as const;
const NONE: RenewalFilter = { q: "", state: "open", from: "", to: "" };

function daysText(days: number): string {
  if (days === 0) return t("renewals.today");
  return tf(days > 0 ? (days === 1 ? "renewals.inOne" : "renewals.in") : (days === -1 ? "renewals.agoOne" : "renewals.ago"), { n: Math.abs(days) });
}

function Totals({ totals }: { totals: RenewalTotals }) {
  const decided = totals.renewed + totals.lost;
  const kept = decided === 0 ? "–" : `${String(Math.round((totals.renewed / decided) * 100))}%`;
  const reasons = LOST_REASONS.flatMap((reason) => ((totals.lost_reasons[reason] ?? 0) === 0 ? [] : [`${word("renewals.reason", reason)} ${String(totals.lost_reasons[reason])}`]));
  return (
    <div className="space-y-2">
      <dl className="flex flex-wrap gap-3">
        {([...(["due", "quoted", "renewed", "lost"] as const).map((state) => [word("renewals.state", state), String(totals[state])] as const), [t("renewals.kept"), kept] as const]).map(([label, value]) => (
          <div key={label} className="min-w-24 rounded-lg border border-border px-4 py-2"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-lg font-semibold tabular-nums">{value}</dd></div>
        ))}
      </dl>
      {reasons.length === 0 ? null : <p className="text-sm text-muted-foreground">{tf("renewals.why", { reasons: reasons.join(", ") })}</p>}
    </div>
  );
}

export function Renewals({ canChoosePartner, onOpen }: { canChoosePartner: boolean; onOpen: (row: RenewalRow) => void }) {
  const [form, setForm] = useState<RenewalFilter>(NONE);
  const [applied, setApplied] = useState<RenewalFilter>(NONE);
  const [partner, setPartner] = useState<string | undefined>();
  const [pages, setPages] = useState<readonly (string | undefined)[]>([undefined]);
  const after = pages[pages.length - 1];
  const [list] = useLoad((signal) => listRenewals(applied, partner, after, signal), `${JSON.stringify(applied)}:${partner ?? ""}:${after ?? ""}`);
  const [totals] = useLoad((signal) => renewalTotals(applied, partner, signal), `totals:${applied.from}:${applied.to}:${partner ?? ""}`);
  const set = (key: keyof RenewalFilter) => (value: string) => setForm({ ...form, [key]: value });
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("renewals.intro")}</p>
      {totals.status === "ok" ? <Totals totals={totals.data} /> : null}
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
        event.preventDefault();
        setPages([undefined]);
        setApplied(form);
      }}>
        <div className="min-w-56 flex-1"><TextField label={t("policies.search")} value={form.q} onChange={set("q")} /></div>
        <SelectField label={t("partners.status")} value={form.state} options={[{ value: "", label: t("console.any") }, ...options("renewals.state", STATES)]} onChange={set("state")} />
        <TextField label={t("renewals.from")} value={form.from} onChange={set("from")} />
        <TextField label={t("renewals.to")} value={form.to} onChange={set("to")} />
        <Button type="submit" variant="primary">{t("common.apply")}</Button>
      </form>
      {canChoosePartner ? <PartnerFilter onChange={(id) => {
        setPages([undefined]);
        setPartner(id);
      }} /> : null}
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <>
          <DataTable<RenewalRow> rows={list.data.data} rowKey={(row) => row.policy_id} empty={t("renewals.none")} columns={[
            { key: "ends", label: t("renewals.ends"), render: (row) => <div>{formatDate(row.policy_end_on)}<p className="text-xs text-muted-foreground">{daysText(row.days_left)}</p></div> },
            { key: "number", label: t("policies.number"), render: (row) => row.insurer_policy_number },
            { key: "vehicle", label: t("policies.vehicle"), render: (row) => row.vehicle_registration_number ?? word("policies.line", row.line_of_business) },
            ...(canChoosePartner ? [{ key: "partner", label: t("policies.partner"), render: (row: RenewalRow) => row.partner_code }] : []),
            { key: "premium", label: t("renewals.lastPremium"), align: "right", render: (row) => formatAmount(row.net_premium_amount) },
            { key: "state", label: t("partners.status"), render: (row) => <Chip label={word("renewals.state", row.state)} tone={TONES[row.state]} /> },
            { key: "open", label: t("common.actions"), render: (row) => <Button variant="ghost" onClick={() => onOpen(row)}>{t("partners.open")}</Button> },
          ]} />
          <Pages pages={pages} next={list.data.meta?.next} onChange={setPages} />
        </>
      ) : null}
    </div>
  );
}

function Lost({ policyId, onClose, onDone }: { policyId: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState<LostReason | "">("");
  const [note, setNote] = useState("");
  const action = useAction();
  const save = async () => {
    if ((await action.run(() => actOnRenewal(policyId, "lost", { reason, ...(note.trim() === "" ? {} : { note: note.trim() }) }))) !== undefined) onDone();
  };
  return (
    <Section title={t("renewals.lost")}>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label={t("renewals.whyLost")} value={reason} options={[{ value: "", label: "–" }, ...options("renewals.reason", LOST_REASONS)]} onChange={setReason} />
        <TextField label={t(reason === "other" ? "renewals.noteNeeded" : "renewals.note")} value={note} onChange={setNote} errors={fieldErrors(action.error, "note")} />
      </div>
      <ProblemBanner error={action.error} />
      <div className="flex gap-2">
        <Button variant="primary" disabled={action.pending || reason === "" || (reason === "other" && note.trim() === "")} onClick={() => void save()}>{t("common.save")}</Button>
        <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
      </div>
    </Section>
  );
}

export interface QuoteAnswers {
  readonly zone: string;
  readonly age: string;
}

/** The two answers a new quote cannot take from the ending policy. */
function StartQuote({ choices, onStart }: { choices: RenewalChoices; onStart: (answers: QuoteAnswers) => void }) {
  const [answers, setAnswers] = useState<QuoteAnswers>({ zone: "", age: "" });
  const blank = { value: "", label: "–" };
  return (
    <Section title={t("renewals.quote")}>
      <p className="text-sm text-muted-foreground">{t("renewals.quoteHint")}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label={t("form.field.inputs.zone")} value={answers.zone} options={[blank, ...choices.zones.map((zone) => ({ value: zone, label: zone }))]} onChange={(zone) => setAnswers({ ...answers, zone })} />
        <SelectField label={t("form.field.inputs.vehicle_age")} value={answers.age} options={[blank, ...choices.ages]} onChange={(age) => setAnswers({ ...answers, age })} />
      </div>
      <Button variant="primary" disabled={answers.zone === "" || answers.age === ""} onClick={() => onStart(answers)}>{t("renewals.startQuote")}</Button>
    </Section>
  );
}

/** `savedQuote` is the quote made in this card; it is noted for the renewal once. */
export function RenewalPage({ policyId, savedQuote, canAct, choicesFor, onRead, onQuote, onBook }: {
  policyId: string;
  savedQuote: string | undefined;
  canAct: boolean;
  choicesFor: (policy: PolicyDetail) => RenewalChoices | undefined;
  onRead: (row: RenewalRow) => void;
  onQuote: (policy: PolicyDetail, answers: QuoteAnswers) => void;
  onBook: (row: RenewalRow) => void;
}) {
  const [asking, setAsking] = useState<"quote" | "lost" | undefined>();
  const action = useAction();
  const [state, reload] = useLoad(async (signal) => {
    const [row, policy] = await Promise.all([getRenewal(policyId, signal), getPolicy(policyId, signal)]);
    const isNew = canAct && savedQuote !== undefined && row.quote_id !== savedQuote && (row.state === "due" || row.state === "quoted");
    return { row: isNew ? await actOnRenewal(policyId, "quote", { quote_id: savedQuote }) : row, policy };
  }, `${policyId}:${savedQuote ?? ""}`);
  useRead(state.status === "ok" ? { status: "ok", data: state.data.row } : { status: state.status }, onRead);
  if (state.status === "loading") return <Loading />;
  if (state.status === "error") return <ProblemBanner error={state.error} />;
  const { row, policy } = state.data;
  const open = row.state === "due" || row.state === "quoted";
  const choices = choicesFor(policy);
  const reopen = async () => {
    if ((await action.run(() => actOnRenewal(policyId, "reopen"))) !== undefined) reload();
  };
  return (
    <div className="space-y-4">
      <ProblemBanner error={action.error} />
      <Section title={`${row.insurer_policy_number} · ${daysText(row.days_left)}`} actions={canAct ? (
        <>
          {open && choices !== undefined ? <Button variant={row.state === "due" ? "primary" : "secondary"} onClick={() => setAsking("quote")}>{t("renewals.quote")}</Button> : null}
          {open ? <Button variant={row.state === "quoted" ? "primary" : "secondary"} onClick={() => onBook(row)}>{t("renewals.book")}</Button> : null}
          {open ? <Button variant="ghost" onClick={() => setAsking("lost")}>{t("renewals.lost")}</Button> : null}
          {row.state === "lost" ? <Button disabled={action.pending} onClick={() => void reopen()}>{t("renewals.reopen")}</Button> : null}
        </>
      ) : undefined}>
        <Chip label={word("renewals.state", row.state)} tone={TONES[row.state]} />
        <Facts rows={[
          [t("renewals.ends"), formatDate(row.policy_end_on)], [t("renewals.lastPremium"), formatAmount(row.net_premium_amount)], [t("policies.holder"), policy.policyholder.full_name], [t("policies.holderMobile"), policy.policyholder.mobile_number],
          ...(policy.motor === null ? [[t("policies.line"), word("policies.line", policy.line_of_business)] as const] : [[t("policies.vehicle"), `${policy.motor.vehicle_registration_number} · ${policy.motor.vehicle_make} ${policy.motor.vehicle_model}`] as const, [t("policies.cover"), word("policies.cover", policy.motor.cover_type)] as const]),
          ...(row.renewed_by_policy_number === null ? [] : [[t("renewals.renewedBy"), row.renewed_by_policy_number] as const]),
          ...(row.lost_reason === null || row.state !== "lost" ? [] : [[t("renewals.whyLost"), [word("renewals.reason", row.lost_reason), row.lost_note].filter(Boolean).join(": ")] as const]),
        ]} />
      </Section>
      {asking === "quote" && choices !== undefined ? <StartQuote choices={choices} onStart={(answers) => {
        setAsking(undefined);
        onQuote(policy, answers);
      }} /> : null}
      {asking === "lost" ? <Lost policyId={policyId} onClose={() => setAsking(undefined)} onDone={() => {
        setAsking(undefined);
        reload();
      }} /> : null}
    </div>
  );
}
