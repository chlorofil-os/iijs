/** Partners: the list, a new partner, and one partner with its status, KYC details and documents. */
import { useState } from "react";
import { isProblem } from "../../api-client";
import { formatDate } from "../../locale";
import { t } from "../../strings";
import { Button, CheckField, Chip, DataTable, fieldErrors, Loading, Modal, Notice, ProblemBanner, Section, SelectField, TextField, type Tone, useAction, useLoad } from "../common";
import { createPartner, getKyc, getPartner, type KycDetails, listPartners, MOVES, movePartner, type Partner, PARTNER_STATUSES, PARTNER_TYPES, type PartnerStatus, type PartnerType, patchPartner, putKyc, resendInvite } from "./api";
import { StatementSection } from "./Statement";
import { TaxProfileSection } from "./TaxProfile";
import { DocumentsSection, Facts, options, Pages, ReasonDialog, useRead, word } from "./parts";

const TONES: Readonly<Record<PartnerStatus, Tone>> = { draft: "neutral", pending_kyc: "warning", rejected: "danger", active: "success", inactive: "neutral", suspended: "danger", terminated: "neutral" };

export function NewPartner({ onDone }: { onDone: (partner: Partner, sent: boolean) => void }) {
  const [form, setForm] = useState({ full_name: "", mobile_number: "", email_address: "", pin_code: "" });
  const [type, setType] = useState<PartnerType>("sales_person");
  const action = useAction();
  const field = (key: keyof typeof form, label: string, mode?: "tel" | "email" | "numeric") => (
    <TextField label={label} value={form[key]} onChange={(value) => setForm({ ...form, [key]: value })} errors={fieldErrors(action.error, key)} {...(mode === undefined ? {} : { inputMode: mode })} />
  );
  const save = async () => {
    const made = await action.run(() => createPartner({ ...Object.fromEntries(Object.entries(form).map(([key, value]) => [key, value.trim()])), partner_type: type }));
    if (made !== undefined) onDone(made, made.invite_sent);
  };
  return (
    <Section title={t("partners.new")}>
      {field("full_name", t("partners.name"))}
      {field("mobile_number", t("partners.mobile"), "tel")}
      {field("email_address", t("partners.email"), "email")}
      {field("pin_code", t("partners.pin"), "numeric")}
      <SelectField label={t("partners.type")} value={type} options={options("partners.type", PARTNER_TYPES)} onChange={setType} />
      <ProblemBanner error={action.error} />
      <Button variant="primary" disabled={action.pending || Object.values(form).some((value) => value.trim() === "")} onClick={() => void save()}>{t("partners.create")}</Button>
    </Section>
  );
}

const KYC_FIELDS = [
  ["pan", "kyc.pan"], ["bank_account_number", "kyc.account"], ["ifsc_code", "kyc.ifsc"], ["bank_name", "kyc.bank"], ["account_holder_name", "kyc.holder"], ["address_line_1", "kyc.address"],
  ["address_line_2", "kyc.address2"], ["city", "kyc.city"], ["state_code", "kyc.state"], ["pin_code", "kyc.pin"], ["licence_number", "kyc.licence"], ["licence_expires_on", "kyc.licenceExpires"],
  ["aadhaar_last_four_digits", "kyc.aadhaar"],
] as const;
const CAPITALS: ReadonlySet<string> = new Set(["pan", "ifsc_code"]);

function KycDialog({ partnerId, recorded, onClose, onDone }: { partnerId: string; recorded: boolean; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState<Readonly<Record<string, string>>>({});
  const action = useAction();
  const save = async () => {
    const body = Object.fromEntries(Object.entries(form).map(([key, value]) => [key, value.trim()]).filter(([, value]) => value !== ""));
    if ((await action.run(() => putKyc(partnerId, body))) !== undefined) onDone();
  };
  return (
    <Modal title={t("kyc.title")} onClose={onClose}>
      {recorded ? <Notice tone="warning">{t("kyc.keep")} {t("kyc.warning")}</Notice> : null}
      <div className="grid max-h-96 gap-3 overflow-y-auto sm:grid-cols-2">
        {KYC_FIELDS.map(([key, label]) => (
          <TextField key={key} label={t(label)} value={form[key] ?? ""} autoComplete="off" errors={fieldErrors(action.error, key)}
            onChange={(value) => setForm({ ...form, [key]: CAPITALS.has(key) ? value.toUpperCase() : value })} />
        ))}
      </div>
      <ProblemBanner error={action.error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={action.pending || Object.values(form).every((value) => value.trim() === "")} onClick={() => void save()}>{t("common.save")}</Button>
      </div>
    </Modal>
  );
}

function KycSection({ partnerId, canEdit, version, onChange }: { partnerId: string; canEdit: boolean; version: number; onChange: () => void }) {
  const [state] = useLoad<KycDetails | null>((signal) => getKyc(partnerId, signal).catch((error: unknown) => {
    if (isProblem(error, "not_found")) return null;
    throw error;
  }), `${partnerId}:${String(version)}`);
  const [editing, setEditing] = useState(false);
  const kyc = state.status === "ok" ? state.data : null;
  return (
    <Section title={t("kyc.title")} actions={canEdit ? <Button onClick={() => setEditing(true)}>{t("kyc.edit")}</Button> : undefined}>
      {state.status === "loading" ? <Loading /> : null}
      {state.status === "error" ? <ProblemBanner error={state.error} /> : null}
      {state.status === "ok" && kyc === null ? <p className="text-sm text-muted-foreground">{t("kyc.none")}</p> : null}
      {kyc === null ? null : (
        <>
          <div className="flex flex-wrap gap-2">
            {(["pan", "bank", "authority_to_solicit"] as const).map((gate) => <Chip key={gate} label={word(kyc.gates[gate] ? "kyc.gate" : "kyc.gateOff", gate)} tone={kyc.gates[gate] ? "success" : "neutral"} />)}
          </div>
          <Facts rows={[
            [t("kyc.pan"), kyc.pan_masked], [t("kyc.account"), kyc.bank_account_masked], [t("kyc.ifsc"), kyc.ifsc_code], [t("kyc.bank"), kyc.bank_name], [t("kyc.holder"), kyc.account_holder_name],
            [t("kyc.address"), [kyc.address_line_1, kyc.address_line_2, kyc.city, kyc.pin_code].filter((part) => part !== null).join(", ")],
            [t("kyc.licence"), kyc.licence_number], [t("kyc.licenceExpires"), kyc.licence_expires_on === null ? null : formatDate(kyc.licence_expires_on)],
          ]} />
        </>
      )}
      {editing ? <KycDialog partnerId={partnerId} recorded={kyc !== null} onClose={() => setEditing(false)} onDone={() => {
        setEditing(false);
        onChange();
      }} /> : null}
    </Section>
  );
}

export function PartnerPage({ partnerId, canEdit, isFinance, onRead }: { partnerId: string; canEdit: boolean; isFinance: boolean; onRead: (partner: Partner) => void }) {
  const [version, setVersion] = useState(0);
  const [state] = useLoad((signal) => getPartner(partnerId, signal), `${partnerId}:${String(version)}`);
  const [moving, setMoving] = useState<PartnerStatus | undefined>();
  const [message, setMessage] = useState<string | undefined>();
  useRead(state, onRead);
  const action = useAction();
  const refresh = () => setVersion((current) => current + 1);
  if (state.status === "loading" && version === 0) return <Loading />;
  if (state.status === "error") return <ProblemBanner error={state.error} />;
  if (state.status !== "ok") return <Loading />;
  const partner = state.data;
  return (
    <div className="space-y-4">
      {message === undefined ? null : <Notice>{message}</Notice>}
      <ProblemBanner error={action.error} />
      <Section title={`${partner.partner_code} · ${partner.full_name ?? ""}`} actions={canEdit ? (
        <>
          {MOVES[partner.status].map((to) => <Button key={to} variant={to === "active" || to === "pending_kyc" ? "primary" : "secondary"} onClick={() => setMoving(to)}>{word("partners.move", to)}</Button>)}
          {partner.user_status === "invited" ? (
            <Button disabled={action.pending} onClick={() => void action.run(async () => setMessage((await resendInvite(partnerId)).invite_sent ? t("partners.resent") : t("partners.notResent")))}>{t("partners.resend")}</Button>
          ) : null}
        </>
      ) : undefined}>
        <Chip label={word("partners.status", partner.status)} tone={TONES[partner.status]} />
        <Facts rows={[
          [t("partners.type"), word("partners.type", partner.partner_type)], [t("partners.mobile"), partner.mobile_number], [t("partners.email"), partner.email_address], [t("partners.pin"), partner.pin_code],
          [t("partners.authority"), partner.is_solicitation_authorised ? t("common.yes") : t("common.no")], [t("partners.created"), formatDate(partner.created_at)],
        ]} />
        <CheckField label={t("partners.selfBooking")} checked={partner.is_self_booking_enabled} disabled={!canEdit || action.pending}
          onChange={(on) => void action.run(() => patchPartner(partnerId, { is_self_booking_enabled: on })).then(refresh)} />
      </Section>
      <KycSection partnerId={partnerId} canEdit={canEdit} version={version} onChange={refresh} />
      <DocumentsSection base={`/partners/${encodeURIComponent(partnerId)}`} types={["pan", "bank_passbook", "licence"]} canUpload={canEdit} canDecide={canEdit} onChange={refresh} />
      {isFinance ? <TaxProfileSection partnerId={partnerId} /> : null}
      <StatementSection partnerId={partnerId} />
      {moving === undefined ? null : (
        <ReasonDialog title={word("partners.move", moving)} body={word("partners.effect", moving)} confirm={word("partners.move", moving)} onClose={() => setMoving(undefined)}
          work={async (reason) => {
            await movePartner(partnerId, moving, reason);
            refresh();
          }} />
      )}
    </div>
  );
}

export function Partners({ canEdit, onOpen, onNew }: { canEdit: boolean; onOpen: (row: Partner) => void; onNew: () => void }) {
  const [code, setCode] = useState("");
  const [status, setStatus] = useState<PartnerStatus | "">("");
  const [applied, setApplied] = useState("");
  const [pages, setPages] = useState<readonly (string | undefined)[]>([undefined]);
  const after = pages[pages.length - 1];
  const [list] = useLoad((signal) => listPartners({ code: applied, status }, after, signal), `${applied}:${status}:${after ?? ""}`);
  return (
    <div className="space-y-3">
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
        event.preventDefault();
        setPages([undefined]);
        setApplied(code);
      }}>
        <TextField label={t("partners.codeSearch")} value={code} onChange={setCode} inputMode="numeric" />
        <SelectField<PartnerStatus | ""> label={t("partners.status")} value={status} options={[{ value: "", label: t("console.any") }, ...options("partners.status", PARTNER_STATUSES)]} onChange={(value) => {
          setPages([undefined]);
          setStatus(value);
        }} />
        <Button type="submit">{t("common.apply")}</Button>
        {canEdit ? <Button variant="primary" onClick={onNew}>{t("partners.new")}</Button> : null}
      </form>
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <>
          <DataTable<Partner> rows={list.data.data} rowKey={(row) => row.partner_id} empty={t("partners.none")} columns={[
            { key: "code", label: t("partners.code"), render: (row) => row.partner_code },
            { key: "name", label: t("partners.name"), render: (row) => row.full_name },
            { key: "type", label: t("partners.type"), render: (row) => word("partners.type", row.partner_type) },
            { key: "mobile", label: t("partners.mobile"), render: (row) => row.mobile_number },
            { key: "status", label: t("partners.status"), render: (row) => <Chip label={word("partners.status", row.status)} tone={TONES[row.status]} /> },
            { key: "open", label: t("common.actions"), render: (row) => <Button variant="ghost" onClick={() => onOpen(row)}>{t("partners.open")}</Button> },
          ]} />
          <Pages pages={pages} next={list.data.meta?.next} onChange={setPages} />
        </>
      ) : null}
    </div>
  );
}
