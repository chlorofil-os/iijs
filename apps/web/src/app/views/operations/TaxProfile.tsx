/** The dated tax profile of a partner, kept by finance: it decides TDS and GST on every commission. */
import { useState } from "react";
import { formatDate } from "../../locale";
import { t, tf } from "../../strings";
import { Button, CheckField, DataTable, fieldErrors, Loading, Panel, ProblemBanner, Section, SelectField, TextField, useAction, useLoad } from "../common";
import { listTaxProfiles, putTaxProfile, type TaxProfileRow } from "./api";
import { options, word } from "./parts";

export const CATEGORIES = ["individual", "company", "huf", "other"] as const;
export const PAN_STATES = ["valid", "invalid", "missing"] as const;

export function validity(from: string, to: string | null): string {
  return to === null ? tf("rules.since", { from: formatDate(from) }) : tf("rules.between", { from: formatDate(from), to: formatDate(to) });
}

function NewProfile({ partnerId, onClose, onDone }: { partnerId: string; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ valid_from: "", tds_section: "", state_code: "", gstin: "" });
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>("individual");
  const [pan, setPan] = useState<(typeof PAN_STATES)[number]>("valid");
  const [registered, setRegistered] = useState(false);
  const action = useAction();
  const text = (key: keyof typeof form, label: string) => <TextField label={label} value={form[key]} onChange={(value) => setForm({ ...form, [key]: key === "gstin" ? value.toUpperCase() : value })} errors={fieldErrors(action.error, key)} />;
  const save = async () => {
    const done = await action.run(() => putTaxProfile(partnerId, { valid_from: form.valid_from.trim(), tds_section: form.tds_section.trim(), state_code: form.state_code.trim(), tax_category: category, pan_status: pan,
      is_gst_registered: registered, ...(registered ? { gstin: form.gstin.trim() } : {}) }));
    if (done !== undefined) onDone();
  };
  return (
    <Panel title={t("taxes.new")} onClose={onClose}>
      {text("valid_from", t("taxes.from"))}
      <SelectField label={t("rates.category")} value={category} options={options("rates.category", CATEGORIES)} onChange={setCategory} />
      <SelectField label={t("rates.pan")} value={pan} options={options("rates.pan", PAN_STATES)} onChange={setPan} />
      {text("tds_section", t("rates.section"))}
      {text("state_code", t("kyc.state"))}
      <CheckField label={t("taxes.gst")} checked={registered} onChange={setRegistered} />
      {registered ? text("gstin", t("taxes.gstin")) : null}
      <ProblemBanner error={action.error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={action.pending} onClick={() => void save()}>{t("common.save")}</Button>
      </div>
    </Panel>
  );
}

export function TaxProfileSection({ partnerId }: { partnerId: string }) {
  const [list, reload] = useLoad((signal) => listTaxProfiles(partnerId, signal), partnerId);
  const [adding, setAdding] = useState(false);
  return (
    <Section title={t("taxes.title")} actions={<Button onClick={() => setAdding(true)}>{t("taxes.new")}</Button>}>
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <DataTable<TaxProfileRow> rows={list.data.data} rowKey={(row) => row.tax_profile_id} empty={t("taxes.none")} columns={[
          { key: "valid", label: t("rules.valid"), render: (row) => validity(row.valid_from, row.valid_to) },
          { key: "category", label: t("rates.category"), render: (row) => word("rates.category", row.tax_category) },
          { key: "pan", label: t("rates.pan"), render: (row) => word("rates.pan", row.pan_status) },
          { key: "section", label: t("rates.section"), render: (row) => row.tds_section },
          { key: "gst", label: t("taxes.gstin"), render: (row) => row.gstin ?? "–" },
        ]} />
      ) : null}
      {adding ? <NewProfile partnerId={partnerId} onClose={() => setAdding(false)} onDone={() => {
        setAdding(false);
        reload();
      }} /> : null}
    </Section>
  );
}
