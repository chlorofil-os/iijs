/** Policies: the list, booking one, and one policy with its documents and cancellation. */
import { useState } from "react";
import { formatAmount, formatDate } from "../../locale";
import { t, tf } from "../../strings";
import { Button, Chip, DataTable, fieldErrors, Loading, Notice, ProblemBanner, rowsOf, Section, SelectField, TextField, useAction, useLoad } from "../common";
import { bookPolicy, cancelPolicy, draftFromQuote, getPolicy, getRenewal, type InsurerRow, listInsurers, listPartners, listPolicies, policiesFileUrl, type PolicyDetail, type PolicyDraft, type PolicyRow } from "./api";
import { DocumentsSection, Facts, options, Pages, ReasonForm, useRead, word } from "./parts";

const LINES = ["motor", "health", "non_motor"] as const;
const COVERS = ["comprehensive", "liability_only", "own_damage_only"] as const;
const CLASSES = ["private-car", "two-wheeler", "two-wheeler-pcv", "pcv-taxi", "pcv-three-wheeler", "pcv-bus", "gcv-three-wheeler", "gcv-four-wheeler", "misc-d"] as const;
const FUELS = ["petrol", "diesel", "cng_lpg", "electric"] as const;
const AMOUNT = /^\d{1,10}(\.\d{1,2})?$/;

/** An amount as the server takes it, two decimals as text; undefined when it is not one. */
function amountOf(text: string): string | undefined {
  const value = text.replace(/[,\s]/g, "");
  if (!AMOUNT.test(value)) return undefined;
  const [whole = "0", part = ""] = value.split(".");
  return `${whole.replace(/^0+(?=\d)/, "")}.${part.padEnd(2, "0")}`;
}
/** The sum of two such amounts, in paise, so no figure passes through a float. */
function sumOf(a: string, b: string): string {
  const paise = (BigInt(a.replace(".", "")) + BigInt(b.replace(".", ""))).toString().padStart(3, "0");
  return `${paise.slice(0, -2)}.${paise.slice(-2)}`;
}

type Booked = (policy: PolicyDetail, warnings: readonly string[]) => void;

/** The booking form filled in from a quote, once the server has allowed it. */
export function BookFromQuote({ quoteId, ...rest }: { quoteId: string; ownPartner: boolean; onDone: Booked }) {
  const [draft] = useLoad(() => draftFromQuote(quoteId), quoteId);
  if (draft.status === "loading") return <Loading />;
  if (draft.status === "ok") return <Book {...rest} draft={draft.data} />;
  return <ProblemBanner error={draft.error} />;
}

/** The booking form filled in from the policy that ends, with the premium of the quote made for it while that is still valid. */
export function BookRenewal({ renews, quoteId, ...rest }: { renews: string; quoteId: string | undefined; ownPartner: boolean; onDone: Booked }) {
  const [known] = useLoad(async (signal) => {
    const [previous, renewal, draft] = await Promise.all([getPolicy(renews, signal), getRenewal(renews, signal), quoteId === undefined ? undefined : draftFromQuote(quoteId).catch(() => undefined)]);
    return { previous: { ...previous, partner_code: renewal.partner_code ?? "" }, draft };
  }, `${renews}:${quoteId ?? ""}`);
  if (known.status === "loading") return <Loading />;
  if (known.status === "error") return <ProblemBanner error={known.error} />;
  const { previous, draft } = known.data;
  return <Book {...rest} previous={previous} {...(draft === undefined ? {} : { draft })} />;
}

type Previous = PolicyDetail & { readonly partner_code: string };

/** A day so many days, then years, after another. */
function dayAfter(date: string, days: number, years = 0): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCFullYear(day.getUTCFullYear() + years);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}
const carriedOver = ({ partner_code, policy_end_on, policyholder, motor }: Previous): Readonly<Record<string, string>> => ({
  partner: partner_code, start: dayAfter(policy_end_on, 1), end: dayAfter(policy_end_on, 0, 1), holder: policyholder.full_name, mobile: policyholder.mobile_number.replace(/^\+91/, ""), email: policyholder.email_address ?? "",
  ...(motor === null ? {} : { registration: motor.vehicle_registration_number, make: motor.vehicle_make, model: motor.vehicle_model, seats: String(motor.seat_count), cc: motor.engine_capacity_cc === null ? "" : String(motor.engine_capacity_cc) }),
});

/** `ownPartner` books for the signed-in partner: the server takes the partner from the session. */
export function Book({ ownPartner, draft, previous, onDone }: { ownPartner: boolean; draft?: PolicyDraft; previous?: Previous; onDone: Booked }) {
  const [form, setForm] = useState<Readonly<Record<string, string>>>({
    seats: "5", ...(draft === undefined ? {} : { od: draft.total_od, tp: draft.total_tp, holder: draft.insured_name ?? "", registration: draft.vehicle_no ?? "" }), ...(previous === undefined ? {} : carriedOver(previous)),
  });
  const [line, setLine] = useState<(typeof LINES)[number]>(previous?.line_of_business ?? "motor");
  const [cover, setCover] = useState<(typeof COVERS)[number]>(COVERS.find((name) => name === (draft?.cover_type ?? previous?.motor?.cover_type)) ?? "comprehensive");
  const [vehicleClass, setVehicleClass] = useState<(typeof CLASSES)[number]>(CLASSES.find((name) => name === (draft?.vehicle_class ?? previous?.motor?.vehicle_class_code)) ?? "private-car");
  const [fuel, setFuel] = useState<(typeof FUELS)[number]>(FUELS.find((name) => name === previous?.motor?.fuel_type) ?? "petrol");
  const [insurer, setInsurer] = useState(draft?.insurer_id ?? previous?.insurer_id ?? "");
  const [insurers] = useLoad((signal) => listInsurers(signal), "insurers");
  const [unknownPartner, setUnknownPartner] = useState(false);
  const action = useAction();
  const value = (key: string) => (form[key] ?? "").trim();
  const text = (key: string, label: string, path: string, hint?: string) => (
    <TextField label={label} value={form[key] ?? ""} onChange={(next) => setForm({ ...form, [key]: next })} errors={fieldErrors(action.error, path)} {...(hint === undefined ? {} : { hint })} />
  );
  const ownDamage = cover === "liability_only" ? "0.00" : amountOf(value("od"));
  const thirdParty = cover === "own_damage_only" ? "0.00" : amountOf(value("tp"));
  const net = line === "motor" ? (ownDamage === undefined || thirdParty === undefined ? undefined : sumOf(ownDamage, thirdParty)) : amountOf(value("net"));
  const offered = insurers.status === "ok" ? rowsOf<InsurerRow>(insurers.data).filter((row) => row.lobs === undefined || row.lobs.includes(line)) : [];

  const save = async () => {
    setUnknownPartner(false);
    const made = await action.run(async () => {
      let partner: string | undefined;
      if (!ownPartner) {
        const found = (await listPartners({ code: value("partner"), status: "active" })).data.find((row) => row.partner_code === value("partner"));
        if (found === undefined) {
          setUnknownPartner(true);
          return undefined;
        }
        partner = found.partner_id;
      }
      return bookPolicy({
        ...(partner === undefined ? {} : { partner_id: partner }), ...(draft === undefined ? {} : { source_quote_id: draft.source_quote_id }), ...(previous === undefined ? {} : { renewal_of_policy_id: previous.policy_id }), insurer_id: insurer, insurer_policy_number: value("number"), line_of_business: line, net_premium_amount: net, ...(previous?.product != null && previous.line_of_business === line ? { product: previous.product } : {}),
        policy_start_on: value("start"), policy_end_on: value("end"), ...(value("issued") === "" ? {} : { issued_on: value("issued") }),
        ...(amountOf(value("sum")) === undefined ? {} : { sum_insured_amount: amountOf(value("sum")) }),
        policyholder: { full_name: value("holder"), mobile_number: value("mobile"), ...(value("email") === "" ? {} : { email_address: value("email") }) },
        ...(line === "motor" ? { motor: {
          cover_type: cover, vehicle_class_code: vehicleClass, ...(previous?.motor?.vehicle_subtype != null && previous.motor.vehicle_class_code === vehicleClass ? { vehicle_subtype: previous.motor.vehicle_subtype } : {}), fuel_type: fuel, vehicle_registration_number: value("registration"), vehicle_make: value("make"), vehicle_model: value("model"),
          seat_count: Number(value("seats")), ...(value("cc") === "" ? {} : { engine_capacity_cc: Number(value("cc")) }), own_damage_premium_amount: ownDamage, third_party_premium_amount: thirdParty,
        } } : {}),
      });
    });
    if (made !== undefined) onDone(made, made.warnings ?? []);
  };
  const ready = net !== undefined && insurer !== "" && ["number", "start", "end", "holder", "mobile", ...(ownPartner ? [] : ["partner"])].every((key) => value(key) !== "");

  return (
    <div className="space-y-4">
      {draft === undefined ? null : <Notice>{tf("policies.fromQuote", { id: draft.source_quote_id.slice(-8) })}</Notice>}
      {previous === undefined ? null : <Notice>{tf("renewals.filled", { number: previous.insurer_policy_number })}</Notice>}
      {previous !== undefined && draft?.source_quote_id === undefined ? <p className="text-sm text-muted-foreground">{t("renewals.typePremium")}</p> : null}
      <Section title={t("policies.new")}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {ownPartner ? null : (
            <TextField label={t("policies.partnerCode")} value={form["partner"] ?? ""} onChange={(next) => setForm({ ...form, partner: next })} errors={unknownPartner ? [t("policies.partnerUnknown")] : fieldErrors(action.error, "partner_id")} />
          )}
          <SelectField label={t("policies.line")} value={line} options={options("policies.line", LINES)} onChange={(next) => {
            setLine(next);
            setInsurer("");
          }} />
          <SelectField label={t("policies.insurer")} value={insurer} options={[{ value: "", label: "–" }, ...offered.map((row) => ({ value: row.id, label: row.name }))]} onChange={setInsurer} errors={fieldErrors(action.error, "insurer_id")} />
          {text("number", t("policies.number"), "insurer_policy_number")}
          {text("start", t("policies.start"), "policy_start_on")}
          {text("end", t("policies.end"), "policy_end_on")}
          {text("issued", t("policies.issued"), "issued_on")}
          {line === "motor" ? null : text("net", t("policies.premium"), "net_premium_amount", t("policies.premiumHint"))}
          {line === "motor" ? null : text("sum", t("policies.sumInsured"), "sum_insured_amount")}
        </div>
      </Section>
      <Section title={t("policies.holder")}>
        <div className="grid gap-3 sm:grid-cols-3">
          {text("holder", t("policies.holderName"), "policyholder.full_name")}
          {text("mobile", t("policies.holderMobile"), "policyholder.mobile_number")}
          {text("email", t("policies.holderEmail"), "policyholder.email_address")}
        </div>
      </Section>
      {line === "motor" ? (
        <Section title={t("policies.vehicle")}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <SelectField label={t("policies.class")} value={vehicleClass} options={options("class", CLASSES)} onChange={setVehicleClass} />
            <SelectField label={t("policies.cover")} value={cover} options={options("policies.cover", COVERS)} onChange={setCover} errors={fieldErrors(action.error, "motor.cover_type")} />
            <SelectField label={t("policies.fuel")} value={fuel} options={options("policies.fuel", FUELS)} onChange={setFuel} errors={fieldErrors(action.error, "motor.fuel_type")} />
            {text("registration", t("policies.registration"), "motor.vehicle_registration_number")}
            {text("make", t("policies.make"), "motor.vehicle_make")}
            {text("model", t("policies.model"), "motor.vehicle_model")}
            {text("seats", t("policies.seats"), "motor.seat_count")}
            {text("cc", t("policies.cc"), "motor.engine_capacity_cc")}
            {cover === "liability_only" ? null : text("od", t("policies.od"), "motor.own_damage_premium_amount", t("policies.premiumHint"))}
            {cover === "own_damage_only" ? null : text("tp", t("policies.tp"), "motor.third_party_premium_amount", t("policies.premiumHint"))}
          </div>
          <p className="text-sm font-medium">{tf("policies.net", { amount: net === undefined ? "–" : formatAmount(net) })}</p>
        </Section>
      ) : null}
      <ProblemBanner error={action.error} />
      <Button variant="primary" disabled={!ready || action.pending} onClick={() => void save()}>{t("policies.book")}</Button>
    </div>
  );
}

export function PolicyPage({ policyId, canEdit, canUpload, onRead }: { policyId: string; canEdit: boolean; canUpload: boolean; onRead: (policy: PolicyRow) => void }) {
  const [state, reload] = useLoad((signal) => getPolicy(policyId, signal), policyId);
  useRead(state, onRead);
  const [cancelling, setCancelling] = useState(false);
  const [on, setOn] = useState("");
  if (state.status === "loading") return <Loading />;
  if (state.status === "error") return <ProblemBanner error={state.error} />;
  const policy = state.data;
  return (
    <div className="space-y-4">
      <Section title={policy.insurer_policy_number} actions={canEdit && policy.status === "booked" ? <Button onClick={() => setCancelling(true)}>{t("policies.cancel")}</Button> : undefined}>
        <Chip label={word("policies.status", policy.status)} tone={policy.status === "booked" ? "success" : "neutral"} />
        <Facts rows={[
          [t("policies.line"), word("policies.line", policy.line_of_business)], [t("policies.premium"), formatAmount(policy.net_premium_amount)],
          [t("policies.period"), `${formatDate(policy.policy_start_on)} – ${formatDate(policy.policy_end_on)}`], [t("policies.reporting"), formatDate(policy.reporting_on)],
          [t("policies.holder"), policy.policyholder.full_name], [t("policies.holderMobile"), policy.policyholder.mobile_number],
          ...(policy.motor === null ? [] : [
            [t("policies.vehicle"), `${policy.motor.vehicle_registration_number} · ${policy.motor.vehicle_make} ${policy.motor.vehicle_model}`], [t("policies.class"), word("class", policy.motor.vehicle_class_code)],
            [t("policies.cover"), word("policies.cover", policy.motor.cover_type)], [t("policies.od"), formatAmount(policy.motor.own_damage_premium_amount)], [t("policies.tp"), formatAmount(policy.motor.third_party_premium_amount)],
          ] as const),
        ]} />
      </Section>
      <DocumentsSection base={`/policies/${encodeURIComponent(policyId)}`} types={policy.motor === null ? ["current_policy", "prior_policy"] : ["current_policy", "prior_policy", "rc", "vehicle_photo"]} canUpload={canUpload} canDecide={false} />
      {cancelling ? (
        <ReasonForm title={t("policies.cancelTitle")} body={t("policies.cancelBody")} confirm={t("policies.cancel")} ready={/^\d{4}-\d{2}-\d{2}$/.test(on)} onClose={() => setCancelling(false)}
          work={async (reason) => {
            await cancelPolicy(policyId, on, reason);
            reload();
          }}>
          <TextField label={t("policies.cancelOn")} value={on} onChange={setOn} />
        </ReasonForm>
      ) : null}
    </div>
  );
}

export function Policies({ canImport, canBook, onOpen, onNew, onImport }: { canImport: boolean; canBook: boolean; onOpen: (row: PolicyRow) => void; onNew: () => void; onImport: () => void }) {
  const [q, setQ] = useState("");
  const [applied, setApplied] = useState("");
  const [pages, setPages] = useState<readonly (string | undefined)[]>([undefined]);
  const after = pages[pages.length - 1];
  const [list] = useLoad((signal) => listPolicies({ q: applied, status: "" }, after, signal), `${applied}:${after ?? ""}`);
  return (
    <div className="space-y-3">
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
        event.preventDefault();
        setPages([undefined]);
        setApplied(q);
      }}>
        <div className="min-w-64 flex-1"><TextField label={t("policies.search")} value={q} onChange={setQ} /></div>
        <Button type="submit">{t("common.apply")}</Button>
        {(["xlsx", "csv"] as const).map((format) => (
          <a key={format} className="inline-flex min-h-10 items-center rounded-md border border-input px-3 text-sm hover:bg-muted" href={policiesFileUrl(applied, format)} download>{t(`policies.export.${format}`)}</a>
        ))}
        {canImport ? <Button onClick={onImport}>{t("imports.open")}</Button> : null}
        {canBook ? <Button variant="primary" onClick={onNew}>{t("policies.new")}</Button> : null}
      </form>
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <>
          <DataTable<PolicyRow> rows={list.data.data} rowKey={(row) => row.policy_id} empty={t("policies.none")} columns={[
            { key: "number", label: t("policies.number"), render: (row) => row.insurer_policy_number },
            { key: "line", label: t("policies.line"), render: (row) => word("policies.line", row.line_of_business) },
            { key: "vehicle", label: t("policies.vehicle"), render: (row) => row.motor?.vehicle_registration_number ?? "–" },
            { key: "reporting", label: t("policies.reporting"), render: (row) => formatDate(row.reporting_on) },
            { key: "premium", label: t("policies.premium"), align: "right", render: (row) => formatAmount(row.net_premium_amount) },
            { key: "status", label: t("policies.status"), render: (row) => <Chip label={word("policies.status", row.status)} tone={row.status === "booked" ? "success" : "neutral"} /> },
            { key: "open", label: t("common.actions"), render: (row) => <Button variant="ghost" onClick={() => onOpen(row)}>{t("partners.open")}</Button> },
          ]} />
          <Pages pages={pages} next={list.data.meta?.next} onChange={setPages} />
        </>
      ) : null}
    </div>
  );
}
