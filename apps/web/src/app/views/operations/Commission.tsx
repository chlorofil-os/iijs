/** Commission: the ledger and what cut and pay left owing for everyone it concerns, and the rules and tax rates behind it for staff. */
import { useState } from "react";
import { formatAmount, formatDate } from "../../locale";
import { t, tf } from "../../strings";
import { Button, Chip, DataTable, fieldErrors, Loading, Panel, Notice, ProblemBanner, SelectField, Tabs, TextField, type Tone, useAction, useLoad } from "../common";
import { addTaxRate, approveRule, createRule, type EntryRow, listEntries, listRules, listTaxRates, PARTNER_TYPES, partnerByCode, recompute, type RuleRow, type TaxRateRow } from "./api";
import { options, Pages, PartnerFilter, word } from "./parts";
import { Recoverables } from "./Recoverables";
import { StatementSection } from "./Statement";
import { CATEGORIES, PAN_STATES, validity } from "./TaxProfile";

const KINDS = ["accrual", "no_rule", "reversal", "adjustment"] as const;
const STATES = ["unbatched", "in_batch", "paid", "reversed"] as const;
const STATE_TONES: Readonly<Record<EntryRow["settlement_state"], Tone>> = { unbatched: "warning", in_batch: "info", paid: "success", reversed: "neutral" };
const trimmed = (percent: string): string => (percent.includes(".") ? percent.replace(/\.?0+$/, "") : percent);

/** The three GST parts as one figure, in paise, so no figure passes through a float. */
function gstOf(row: EntryRow): string {
  const total = [row.cgst_amount, row.sgst_amount, row.igst_amount].reduce((sum, value) => sum + BigInt(value.replace(".", "")), 0n);
  const digits = (total < 0n ? -total : total).toString().padStart(3, "0");
  return `${total < 0n ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/** The commission entries, a page at a time; a partner sees its own (WEB-07 statement card). */
export function Ledger({ isFinance }: { isFinance: boolean }) {
  const [partner, setPartner] = useState<string | undefined>();
  const [kind, setKind] = useState<(typeof KINDS)[number] | "">("");
  const [state, setState] = useState<(typeof STATES)[number] | "">("");
  const [pages, setPages] = useState<readonly (string | undefined)[]>([undefined]);
  const [message, setMessage] = useState<string | undefined>();
  const after = pages[pages.length - 1];
  const [list, reload] = useLoad((signal) => listEntries({ kind, state, ...(partner === undefined ? {} : { partner }) }, after, signal), `${kind}:${state}:${partner ?? ""}:${after ?? ""}`);
  const action = useAction();
  const again = async (id: string) => {
    const answer = await action.run(() => recompute(id));
    if (answer === undefined) return;
    setMessage(word("commission.result", answer.result));
    reload();
  };
  const choose = <V,>(set: (value: V) => void) => (value: V) => {
    setPages([undefined]);
    set(value);
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        {isFinance ? <PartnerFilter onChange={choose(setPartner)} /> : null}
        <SelectField<(typeof KINDS)[number] | ""> label={t("commission.kind")} value={kind} options={[{ value: "", label: t("console.any") }, ...options("commission.kind", KINDS)]} onChange={choose(setKind)} />
        <SelectField<(typeof STATES)[number] | ""> label={t("commission.state")} value={state} options={[{ value: "", label: t("console.any") }, ...options("commission.state", STATES)]} onChange={choose(setState)} />
      </div>
      {message === undefined ? null : <Notice>{message}</Notice>}
      <ProblemBanner error={action.error} />
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <>
          <DataTable<EntryRow> rows={list.data.data} rowKey={(row) => row.entry_id} empty={t("commission.none")} columns={[
            { key: "posted", label: t("commission.posted"), render: (row) => formatDate(row.posted_on) },
            { key: "kind", label: t("commission.kind"), render: (row) => (
              <div>
                {word("commission.kind", row.entry_kind)}
                {row.entry_kind === "no_rule" && row.entry_reason !== null ? <p className="text-xs text-muted-foreground">{word("commission.reason", row.entry_reason)}</p> : null}
              </div>
            ) },
            { key: "partner", label: t("policies.partner"), render: (row) => row.partner_code },
            { key: "policy", label: t("policies.number"), render: (row) => row.insurer_policy_number ?? row.entry_reason ?? "–" },
            { key: "amount", label: t("commission.amount"), align: "right", render: (row) => formatAmount(row.commission_amount) },
            { key: "gst", label: t("commission.gst"), align: "right", render: (row) => formatAmount(gstOf(row)) },
            { key: "tds", label: t("commission.tds"), align: "right", render: (row) => formatAmount(row.tds_amount) },
            { key: "payable", label: t("commission.payable"), align: "right", render: (row) => formatAmount(row.payable_amount) },
            { key: "state", label: t("commission.state"), render: (row) => (row.entry_kind === "no_rule" ? null : <Chip label={word("commission.state", row.settlement_state)} tone={STATE_TONES[row.settlement_state]} />) },
            ...(isFinance ? [{ key: "again", label: t("common.actions"), render: (row: EntryRow) => (row.policy_id === null || row.entry_kind === "reversal" || row.settlement_state === "reversed" ? null
              : <Button variant="ghost" disabled={action.pending} onClick={() => void again(row.entry_id)}>{t("commission.recompute")}</Button>) }] : []),
          ]} />
          <Pages pages={pages} next={list.data.meta?.next} onChange={setPages} />
        </>
      ) : null}
    </div>
  );
}

function termsText(rule: RuleRow): string {
  const main = rule.commission_basis === "net_premium" ? tf("rules.net", { net: trimmed(rule.net_premium_commission_percent) })
    : tf("rules.odtp", { od: trimmed(rule.own_damage_commission_percent), tp: trimmed(rule.third_party_commission_percent) });
  return rule.flat_commission_amount === "0.00" ? main : `${main} ${tf("rules.flat", { amount: formatAmount(rule.flat_commission_amount) })}`;
}
function scopeText(rule: RuleRow): string {
  const who = rule.partner_id !== null ? t("rules.partner") : rule.partner_type !== null ? word("partners.type", rule.partner_type) : t("rules.everyone");
  return [who, word("policies.line", rule.line_of_business), rule.vehicle_class_code === null ? undefined : word("class", rule.vehicle_class_code), rule.cover_type === null ? undefined : word("policies.cover", rule.cover_type),
    rule.fuel_type === null ? undefined : word("policies.fuel", rule.fuel_type)].filter((part) => part !== undefined).join(" · ");
}

const LINES = ["motor", "health", "non_motor"] as const;
const BASES = ["own_damage_third_party", "net_premium"] as const;
const CLASSES = ["private-car", "two-wheeler", "two-wheeler-pcv", "pcv-taxi", "pcv-three-wheeler", "pcv-bus", "gcv-three-wheeler", "gcv-four-wheeler", "misc-d"] as const;
const COVERS = ["comprehensive", "liability_only", "own_damage_only"] as const;
const anyOf = <V extends string>(prefix: string, codes: readonly V[]) => [{ value: "" as V | "", label: t("console.any") }, ...options<V | "">(prefix, codes)];

function NewRule({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState<Readonly<Record<string, string>>>({});
  const [line, setLine] = useState<(typeof LINES)[number]>("motor");
  const [basis, setBasis] = useState<(typeof BASES)[number]>("own_damage_third_party");
  const [type, setType] = useState<(typeof PARTNER_TYPES)[number] | "">("");
  const [vehicle, setVehicle] = useState<(typeof CLASSES)[number] | "">("");
  const [cover, setCover] = useState<(typeof COVERS)[number] | "">("");
  const [unknown, setUnknown] = useState(false);
  const action = useAction();
  const value = (key: string) => (form[key] ?? "").trim();
  const text = (key: string, label: string, path: string) => <TextField label={label} value={form[key] ?? ""} onChange={(next) => setForm({ ...form, [key]: next })} errors={fieldErrors(action.error, path)} />;
  const used = line === "motor" ? basis : "net_premium";
  const save = async () => {
    setUnknown(false);
    const made = await action.run(async () => {
      const partner = value("code") === "" ? undefined : await partnerByCode(value("code"));
      if (value("code") !== "" && partner === undefined) {
        setUnknown(true);
        return undefined;
      }
      return createRule({ valid_from: value("from"), line_of_business: line, commission_basis: used, ...(partner === undefined ? {} : { partner_id: partner.partner_id }), ...(type === "" || partner !== undefined ? {} : { partner_type: type }),
        ...(line !== "motor" || vehicle === "" ? {} : { vehicle_class_code: vehicle }), ...(line !== "motor" || cover === "" ? {} : { cover_type: cover }),
        ...(used === "net_premium" ? { net_premium_commission_percent: value("net") } : { own_damage_commission_percent: value("od") || "0", third_party_commission_percent: value("tp") || "0" }),
        ...(value("flat") === "" ? {} : { flat_commission_amount: /\.\d{2}$/.test(value("flat")) ? value("flat") : `${value("flat")}.00` }) });
    });
    if (made !== undefined) onDone();
  };
  return (
    <Panel title={t("rules.new")} onClose={onClose}>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={t("rules.partnerCode")} value={form["code"] ?? ""} onChange={(next) => setForm({ ...form, code: next })} errors={unknown ? [t("policies.partnerUnknown")] : []} />
        <SelectField<(typeof PARTNER_TYPES)[number] | ""> label={t("rules.partnerType")} value={type} options={anyOf("partners.type", PARTNER_TYPES)} onChange={setType} disabled={value("code") !== ""} />
        <SelectField label={t("policies.line")} value={line} options={options("policies.line", LINES)} onChange={setLine} />
        {line === "motor" ? <SelectField label={t("rules.basis")} value={basis} options={options("rules.basis", BASES)} onChange={setBasis} /> : null}
        {line === "motor" ? <SelectField<(typeof CLASSES)[number] | ""> label={t("policies.class")} value={vehicle} options={anyOf("class", CLASSES)} onChange={setVehicle} /> : null}
        {line === "motor" ? <SelectField<(typeof COVERS)[number] | ""> label={t("policies.cover")} value={cover} options={anyOf("policies.cover", COVERS)} onChange={setCover} /> : null}
        {used === "net_premium" ? text("net", t("rules.netPercent"), "net_premium_commission_percent") : text("od", t("rules.od"), "own_damage_commission_percent")}
        {used === "net_premium" ? null : text("tp", t("rules.tp"), "third_party_commission_percent")}
        {text("flat", t("rules.flatAmount"), "flat_commission_amount")}
        {text("from", t("rules.from"), "valid_from")}
      </div>
      <ProblemBanner error={action.error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={action.pending || value("from") === ""} onClick={() => void save()}>{t("rules.propose")}</Button>
      </div>
    </Panel>
  );
}

function Rules({ userId, isFinance }: { userId: string; isFinance: boolean }) {
  const [list, reload] = useLoad((signal) => listRules(signal), "rules");
  const [adding, setAdding] = useState(false);
  const action = useAction();
  const approve = async (id: string) => {
    if ((await action.run(() => approveRule(id))) !== undefined) reload();
  };
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t("rules.intro")}</p>
      <Button variant="primary" onClick={() => setAdding(true)}>{t("rules.new")}</Button>
      <ProblemBanner error={action.error} />
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <DataTable<RuleRow> rows={list.data.data} rowKey={(row) => row.rule_id} empty={t("rules.none")} columns={[
          { key: "for", label: t("rules.for"), render: scopeText },
          { key: "terms", label: t("rules.terms"), render: termsText },
          { key: "valid", label: t("rules.valid"), render: (row) => validity(row.valid_from, row.valid_to) },
          { key: "state", label: t("partners.status"), render: (row) => <Chip label={t(row.approved_at === null ? "rules.state.proposed" : "rules.state.approved")} tone={row.approved_at === null ? "warning" : "success"} /> },
          { key: "approve", label: t("common.actions"), render: (row) => (isFinance && row.approved_at === null && row.created_by_user_id !== userId
            ? <Button variant="ghost" disabled={action.pending} onClick={() => void approve(row.rule_id)}>{t("rules.approve")}</Button> : null) },
        ]} />
      ) : null}
      {adding ? <NewRule onClose={() => setAdding(false)} onDone={() => {
        setAdding(false);
        reload();
      }} /> : null}
    </div>
  );
}

const TAXES = ["tds", "commission_gst"] as const;
const PARTS = ["cgst", "sgst", "igst"] as const;

function NewRate({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState<(typeof TAXES)[number]>("tds");
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>("individual");
  const [pan, setPan] = useState<(typeof PAN_STATES)[number]>("valid");
  const [part, setPart] = useState<(typeof PARTS)[number]>("cgst");
  const [form, setForm] = useState<Readonly<Record<string, string>>>({});
  const action = useAction();
  const value = (key: string) => (form[key] ?? "").trim();
  const text = (key: string, label: string, path: string) => <TextField label={label} value={form[key] ?? ""} onChange={(next) => setForm({ ...form, [key]: next })} errors={fieldErrors(action.error, path)} />;
  const save = async () => {
    const threshold = value("threshold");
    const body = { tax_kind: kind, rate_percent: value("rate"), valid_from: value("from"), ...(kind === "tds" ? { tax_section: value("section"), tax_category: category, pan_status: pan,
      annual_threshold_amount: threshold === "" ? null : /\.\d{2}$/.test(threshold) ? threshold : `${threshold}.00` } : { gst_component: part }) };
    if ((await action.run(() => addTaxRate(body))) !== undefined) onDone();
  };
  return (
    <Panel title={t("rates.new")} onClose={onClose}>
      <SelectField label={t("rates.kind")} value={kind} options={options("rates.kind", TAXES)} onChange={setKind} />
      {kind === "tds" ? (
        <>
          {text("section", t("rates.section"), "tax_section")}
          <SelectField label={t("rates.category")} value={category} options={options("rates.category", CATEGORIES)} onChange={setCategory} />
          <SelectField label={t("rates.pan")} value={pan} options={options("rates.pan", PAN_STATES)} onChange={setPan} />
        </>
      ) : <SelectField label={t("rates.component")} value={part} options={options("rates.component", PARTS)} onChange={setPart} />}
      {text("rate", t("rates.percent"), "rate_percent")}
      {kind === "tds" ? text("threshold", t("rates.threshold"), "annual_threshold_amount") : null}
      {text("from", t("rules.from"), "valid_from")}
      <ProblemBanner error={action.error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={action.pending || value("rate") === "" || value("from") === ""} onClick={() => void save()}>{t("common.save")}</Button>
      </div>
    </Panel>
  );
}

function Rates() {
  const [list, reload] = useLoad((signal) => listTaxRates(signal), "rates");
  const [adding, setAdding] = useState(false);
  return (
    <div className="space-y-3">
      <Notice tone="warning">{t("rates.intro")}</Notice>
      <Button variant="primary" onClick={() => setAdding(true)}>{t("rates.new")}</Button>
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <DataTable<TaxRateRow> rows={list.data.data} rowKey={(row) => row.tax_rate_id} empty={t("rates.none")} columns={[
          { key: "kind", label: t("rates.kind"), render: (row) => word("rates.kind", row.tax_kind) },
          { key: "key", label: t("rates.key"), render: (row) => (row.tax_kind === "tds" ? `${row.tax_section} · ${word("rates.category", row.tax_category)} · ${t("rates.pan")}: ${word("rates.pan", row.pan_status)}` : word("rates.component", row.gst_component)) },
          { key: "rate", label: t("rates.percent"), align: "right", render: (row) => trimmed(row.rate_percent) },
          { key: "threshold", label: t("rates.threshold"), align: "right", render: (row) => (row.annual_threshold_amount === null ? "–" : formatAmount(row.annual_threshold_amount)) },
          { key: "valid", label: t("rules.valid"), render: (row) => validity(row.valid_from, row.valid_to) },
        ]} />
      ) : null}
      {adding ? <NewRate onClose={() => setAdding(false)} onDone={() => {
        setAdding(false);
        reload();
      }} /> : null}
    </div>
  );
}

type View = "ledger" | "owed" | "rules" | "rates";

export function Commission({ userId, isFinance, isStaff, ownPartnerId }: { userId: string; isFinance: boolean; isStaff: boolean; ownPartnerId: string | null | undefined }) {
  const views: readonly View[] = [...(isFinance || !isStaff ? (["ledger", "owed"] as const) : []), ...(isStaff ? (["rules"] as const) : []), ...(isFinance ? (["rates"] as const) : [])];
  const [view, setView] = useState<View>(views[0] ?? "ledger");
  return (
    <div className="space-y-4">
      {views.length > 1 ? <Tabs label={t("console.tab.commission")} tabs={views.map((key) => ({ key, label: t(`commission.${key}`) }))} active={view} onChange={setView} /> : null}
      {view === "ledger" && !isStaff && ownPartnerId != null ? <StatementSection partnerId={ownPartnerId} /> : null}
      {view === "ledger" ? <Ledger isFinance={isFinance} /> : null}
      {view === "owed" ? <Recoverables isFinance={isFinance} /> : null}
      {view === "rules" ? <Rules userId={userId} isFinance={isFinance} /> : null}
      {view === "rates" ? <Rates /> : null}
    </div>
  );
}
