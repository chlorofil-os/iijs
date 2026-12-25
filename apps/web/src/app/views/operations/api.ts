/** The calls of the staff console (doc 06 §5, §6, §8), through the one client of WEB-02. */
import { apiUrl } from "../../api-client";
import { call, getJson, type Page, pageQuery } from "../common";

export const PARTNER_TYPES = ["sales_person", "dealer", "advisor"] as const;
export type PartnerType = (typeof PARTNER_TYPES)[number];
export const PARTNER_STATUSES = ["draft", "pending_kyc", "rejected", "active", "inactive", "suspended", "terminated"] as const;
export type PartnerStatus = (typeof PARTNER_STATUSES)[number];

/** The moves the server allows from each status (PRT-01). */
export const MOVES: Readonly<Record<PartnerStatus, readonly PartnerStatus[]>> = {
  draft: ["pending_kyc"], pending_kyc: ["active", "rejected"], rejected: ["pending_kyc"], active: ["inactive", "suspended", "terminated"],
  inactive: ["active", "terminated"], suspended: ["active"], terminated: [],
};

export interface Partner {
  readonly partner_id: string;
  readonly partner_code: string;
  readonly partner_type: PartnerType;
  readonly status: PartnerStatus;
  readonly is_self_booking_enabled: boolean;
  readonly is_solicitation_authorised: boolean;
  readonly full_name: string | null;
  readonly email_address: string | null;
  readonly mobile_number: string | null;
  readonly pin_code: string | null;
  readonly user_status: string | null;
  readonly created_at: string;
}

/** A partner's KYC as recorded, PAN and bank account masked. */
export interface PartnerKyc {
  readonly pan_masked: string;
  readonly aadhaar_last_four_digits: string | null;
  readonly bank_account_masked: string;
  readonly ifsc_code: string;
  readonly bank_name: string;
  readonly account_holder_name: string;
  readonly address_line_1: string;
  readonly address_line_2: string | null;
  readonly city: string;
  readonly state_code: string;
  readonly pin_code: string;
  readonly licence_number: string | null;
  readonly licence_expires_on: string | null;
}

/** The KYC, `null` while none is recorded, and which proofs stand verified. */
export interface KycDetails {
  readonly kyc: PartnerKyc | null;
  readonly gates: Readonly<Record<"pan" | "bank" | "authority_to_solicit", boolean>>;
}

export interface DocumentRow {
  readonly document_id: string;
  readonly document_type: string;
  readonly version_number: number;
  readonly status: "pending" | "verified" | "rejected";
  readonly virus_scan_status: "pending" | "clean" | "infected" | "error";
  readonly rejection_reason: string | null;
}

export interface PolicyRow {
  readonly policy_id: string;
  readonly partner_id: string;
  readonly insurer_id: string;
  readonly insurer_policy_number: string;
  readonly line_of_business: "motor" | "health" | "non_motor";
  readonly product: string | null;
  readonly net_premium_amount: string;
  readonly policy_start_on: string;
  readonly policy_end_on: string;
  readonly reporting_on: string;
  readonly status: "booked" | "cancelled";
  readonly cancelled_on: string | null;
  readonly motor: null | { readonly cover_type: string; readonly vehicle_class_code: string; readonly vehicle_registration_number: string; readonly vehicle_make: string;
    readonly vehicle_model: string; readonly fuel_type: string; readonly seat_count: number; readonly engine_capacity_cc: number | null; readonly vehicle_subtype: string | null; readonly own_damage_premium_amount: string; readonly third_party_premium_amount: string };
}
export interface PolicyDetail extends PolicyRow {
  readonly policyholder: { readonly full_name: string; readonly mobile_number: string; readonly email_address: string | null };
  readonly warnings?: readonly string[];
}
export type RenewalState = "due" | "quoted" | "renewed" | "lost";
export const LOST_REASONS = ["price", "other_agent", "insurer_direct", "vehicle_sold", "not_reachable", "other"] as const;
export type LostReason = (typeof LOST_REASONS)[number];
export interface RenewalRow {
  readonly policy_id: string;
  readonly partner_code: string | null;
  readonly insurer_id: string;
  readonly insurer_policy_number: string;
  readonly line_of_business: "motor" | "health" | "non_motor";
  readonly net_premium_amount: string;
  readonly policy_end_on: string;
  readonly days_left: number;
  readonly vehicle_registration_number: string | null;
  readonly state: RenewalState;
  readonly quote_id: string | null;
  readonly lost_reason: LostReason | null;
  readonly lost_note: string | null;
  readonly renewed_by_policy_number: string | null;
}
export interface RenewalTotals {
  readonly due: number;
  readonly quoted: number;
  readonly renewed: number;
  readonly lost: number;
  readonly lost_reasons: Readonly<Partial<Record<LostReason, number>>>;
}
export type RenewalFilter = Readonly<Record<"q" | "state" | "from" | "to", string>>;
export const listRenewals = (filter: RenewalFilter, partner: string | undefined, after?: string, signal?: AbortSignal) =>
  getJson<Page<RenewalRow>>("/renewals", { ...pageQuery(25, after), "filter[partner]": partner, ...Object.fromEntries(Object.entries(filter).map(([key, value]) => [`filter[${key}]`, blank(value)])) }, signal);
export const renewalTotals = ({ from, to }: RenewalFilter, partner: string | undefined, signal?: AbortSignal) => getJson<RenewalTotals>("/renewals/totals", { "filter[partner]": partner, "filter[from]": blank(from), "filter[to]": blank(to) }, signal);
export const getRenewal = (id: string, signal?: AbortSignal) => getJson<RenewalRow>(`/renewals/${seg(id)}`, undefined, signal);
export const actOnRenewal = (id: string, action: "quote" | "lost" | "reopen", body: object = {}) => call<RenewalRow>("POST", `/renewals/${seg(id)}/${action}`, { body });

export interface InsurerRow {
  readonly id: string;
  readonly name: string;
  readonly lobs?: readonly string[];
}
export interface ModuleState {
  readonly revision: number;
  readonly configured: readonly string[];
  readonly effective: readonly string[];
  readonly affected?: readonly string[];
}

const seg = encodeURIComponent;
const blank = (value: string): string | undefined => (value.trim() === "" ? undefined : value.trim());

export const listPartners = (filter: { code: string; status: string }, after?: string, signal?: AbortSignal) =>
  getJson<Page<Partner>>("/partners", { ...pageQuery(25, after), "filter[q]": blank(filter.code), "filter[status]": blank(filter.status) }, signal);
export const getPartner = (id: string, signal?: AbortSignal) => getJson<Partner>(`/partners/${seg(id)}`, undefined, signal);
export const createPartner = (body: object) => call<Partner & { readonly invite_sent: boolean }>("POST", "/partners", { body });
export const patchPartner = (id: string, body: object) => call<Partner>("PATCH", `/partners/${seg(id)}`, { body });
export const movePartner = (id: string, to: PartnerStatus, reason: string) => call<Partner>("POST", `/partners/${seg(id)}/status`, { body: { to, reason } });
export const resendInvite = (id: string) => call<{ readonly invite_sent: boolean }>("POST", `/partners/${seg(id)}/invite`, { body: {} });
export const getKyc = (id: string, signal?: AbortSignal) => getJson<KycDetails>(`/partners/${seg(id)}/kyc`, undefined, signal);
export const putKyc = (id: string, body: object) => call<PartnerKyc>("PUT", `/partners/${seg(id)}/kyc`, { body });

/** `base` is the owner's path, `/partners/<id>` or `/policies/<id>`. */
export const listDocuments = (base: string, signal?: AbortSignal) => getJson<Page<DocumentRow>>(`${base}/documents`, undefined, signal);
export function uploadDocument(base: string, type: string, file: File): Promise<DocumentRow> {
  const body = new FormData();
  body.append("document_type", type);
  body.append("file", file);
  return call<DocumentRow>("POST", `${base}/documents`, { body });
}
export const documentUrl = (id: string) => getJson<{ readonly url: string }>(`/documents/${seg(id)}`);
export const decideDocument = (base: string, id: string, body: object) => call<DocumentRow>("POST", `${base}/documents/${seg(id)}/verify`, { body });

export const listPolicies = (filter: { q: string; status: string; partner?: string }, after?: string, signal?: AbortSignal) =>
  getJson<Page<PolicyRow>>("/policies", { ...pageQuery(25, after), "filter[q]": blank(filter.q), "filter[status]": blank(filter.status), "filter[partner]": filter.partner }, signal);
/** The list with the search applied, as a file the server makes (RPT-01), opened as a download. */
export const policiesFileUrl = (q: string, format: "xlsx" | "csv") => apiUrl("/policies/export", { "filter[q]": blank(q), format });
export const getPolicy = (id: string, signal?: AbortSignal) => getJson<PolicyDetail>(`/policies/${seg(id)}`, undefined, signal);
export interface QuoteRow {
  readonly id: string;
  readonly vehicle_class: string;
  readonly cover_type: string;
  readonly insurer_id?: string;
  readonly insured_name?: string;
  readonly vehicle_no?: string;
  readonly final_premium: string;
  readonly created_at: string;
  readonly valid_until: string;
  readonly owner?: { readonly user_id: string; readonly full_name: string | null };
}
export type QuoteFilter = Readonly<Record<"q" | "owner" | "vehicle_class" | "cover_type" | "insurer" | "validity" | "from" | "to" | "premium_min" | "premium_max" | "sort", string>>;
export const listQuotes = ({ sort, ...filter }: QuoteFilter, after?: string, signal?: AbortSignal) =>
  getJson<Page<QuoteRow>>("/quotes", { ...pageQuery(25, after), sort, ...Object.fromEntries(Object.entries(filter).map(([key, value]) => [`filter[${key}]`, blank(value)])) }, signal);
export const getQuote = (id: string, signal?: AbortSignal) => getJson<unknown>(`/quotes/${seg(id)}`, undefined, signal);

/** What a quote already knows of the policy that follows from it. */
export interface PolicyDraft {
  readonly source_quote_id: string;
  readonly vehicle_class: string;
  readonly cover_type: string;
  readonly total_od: string;
  readonly total_tp: string;
  readonly insurer_id?: string;
  readonly insured_name?: string;
  readonly vehicle_no?: string;
}
export const draftFromQuote = (quoteId: string) => call<PolicyDraft>("POST", `/quotes/${seg(quoteId)}/convert`);
export const bookPolicy = (body: object) => call<PolicyDetail>("POST", "/policies", { body });
export const cancelPolicy = (id: string, cancelledOn: string, reason: string) => call<PolicyDetail>("POST", `/policies/${seg(id)}/cancel`, { body: { cancelled_on: cancelledOn, reason } });
export const listInsurers = (signal?: AbortSignal) => getJson<Page<InsurerRow> | readonly InsurerRow[]>("/insurers", undefined, signal);

export const getModules = (signal?: AbortSignal) => getJson<ModuleState>("/settings/modules", undefined, signal);
export const changeModule = (revision: number, name: string, on: boolean, reason: string, preview: boolean) =>
  call<ModuleState>("PATCH", "/settings/modules", { body: { revision, changes: { [name]: on }, reason, preview } });

export interface TaxRateRow {
  readonly tax_rate_id: string;
  readonly tax_kind: "tds" | "commission_gst";
  readonly tax_section: string;
  readonly tax_category: string;
  readonly pan_status: string;
  readonly gst_component: string;
  readonly rate_percent: string;
  readonly annual_threshold_amount: string | null;
  readonly valid_from: string;
  readonly valid_to: string | null;
}
export interface RuleRow {
  readonly rule_id: string;
  readonly partner_id: string | null;
  readonly partner_type: string | null;
  readonly insurer_id: string | null;
  readonly line_of_business: string;
  readonly vehicle_class_code: string | null;
  readonly cover_type: string | null;
  readonly fuel_type: string | null;
  readonly commission_basis: "own_damage_third_party" | "net_premium";
  readonly own_damage_commission_percent: string;
  readonly third_party_commission_percent: string;
  readonly net_premium_commission_percent: string;
  readonly flat_commission_amount: string;
  readonly created_by_user_id: string;
  readonly approved_at: string | null;
  readonly valid_from: string;
  readonly valid_to: string | null;
}
export interface EntryRow {
  readonly entry_id: string;
  readonly partner_code: string;
  readonly insurer_policy_number: string | null;
  readonly partner_id: string;
  readonly policy_id: string | null;
  readonly entry_kind: "accrual" | "no_rule" | "reversal" | "adjustment";
  readonly settlement_state: "unbatched" | "in_batch" | "paid" | "reversed";
  readonly posted_on: string;
  readonly commission_period_on: string;
  readonly commission_amount: string;
  readonly cgst_amount: string;
  readonly sgst_amount: string;
  readonly igst_amount: string;
  readonly tds_amount: string;
  readonly payable_amount: string;
  readonly entry_reason: string | null;
}
export interface TaxProfileRow {
  readonly tax_profile_id: string;
  readonly tax_category: string;
  readonly pan_status: string;
  readonly tds_section: string;
  readonly is_gst_registered: boolean;
  readonly gstin: string | null;
  readonly state_code: string;
  readonly valid_from: string;
  readonly valid_to: string | null;
}

export const listTaxRates = (signal?: AbortSignal) => getJson<Page<TaxRateRow>>("/tax-rates", undefined, signal);
export const addTaxRate = (body: object) => call<{ readonly tax_rate_id: string }>("POST", "/tax-rates", { body });
export const listRules = (signal?: AbortSignal) => getJson<Page<RuleRow>>("/commission-rules", undefined, signal);
export const createRule = (body: object) => call<RuleRow>("POST", "/commission-rules", { body });
export const approveRule = (id: string) => call<RuleRow>("POST", `/commission-rules/${seg(id)}/approve`, { body: {} });
export const listEntries = (filter: { kind: string; state: string; partner?: string }, after?: string, signal?: AbortSignal) =>
  getJson<Page<EntryRow>>("/commission-entries", { ...pageQuery(25, after), "filter[kind]": blank(filter.kind), "filter[state]": blank(filter.state), "filter[partner]": filter.partner }, signal);
export interface RecoverableRow {
  readonly recoverable_id: string;
  readonly partner_id: string;
  readonly partner_code: string;
  readonly recoverable_kind: "unpaid_tds" | "clawback" | "repriced";
  readonly recovery_mode: "offset" | "receivable";
  readonly recoverable_amount: string;
  readonly created_at: string;
  readonly settled_on: string | null;
  readonly state: "receivable" | "settled" | "unbatched" | "in_batch" | "recovered";
}
export const listRecoverables = (partner: string | undefined, after: string | undefined, signal?: AbortSignal) =>
  getJson<Page<RecoverableRow>>("/commission-recoverables", { ...pageQuery(25, after), "filter[partner]": partner }, signal);
export const settleRecoverable = (id: string, body: { settled_on: string; reference: string }) => call<RecoverableRow>("POST", `/commission-recoverables/${seg(id)}/settle`, { body });
export const recompute = (id: string) => call<{ readonly result: string }>("POST", `/commission-entries/${seg(id)}/recompute`, { body: {} });
export const listTaxProfiles = (id: string, signal?: AbortSignal) => getJson<Page<TaxProfileRow>>(`/partners/${seg(id)}/tax-profile`, undefined, signal);
export const putTaxProfile = (id: string, body: object) => call<TaxProfileRow>("PUT", `/partners/${seg(id)}/tax-profile`, { body });
/** The partner with exactly this code, whatever its status. */
export const partnerByCode = async (code: string) => (await listPartners({ code, status: "" })).data.find((row) => row.partner_code === code.trim());

export type PayoutStatus = "draft" | "approved" | "paid" | "reconciled" | "failed" | "reversed" | "cancelled";
export interface PayoutRow {
  readonly batch_id: string;
  readonly partner_code: string | null;
  readonly period_start_on: string;
  readonly period_end_on: string;
  readonly status: PayoutStatus;
  readonly created_by_user_id: string;
  readonly total_payable_amount: string;
  readonly reference: string | null;
  readonly paid_on: string | null;
  readonly invoice_number: string | null;
}
export interface PayoutDetail extends PayoutRow {
  readonly items: readonly Omit<EntryRow, "settlement_state" | "partner_code" | "insurer_policy_number">[];
}
export const listPayouts = (status: string, partner: string | undefined, after?: string, signal?: AbortSignal) => getJson<Page<PayoutRow>>("/payout-batches", { ...pageQuery(25, after), "filter[status]": blank(status), "filter[partner]": partner }, signal);
export const getPayout = (id: string, signal?: AbortSignal) => getJson<PayoutDetail>(`/payout-batches/${seg(id)}`, undefined, signal);
export const createPayout = (body: object) => call<PayoutRow>("POST", "/payout-batches", { body });
export const actOnPayout = (id: string, action: "approve" | "reference" | "clear-reference" | "cancel", body: object = {}) =>
  call<PayoutRow & { readonly warnings?: readonly string[] }>("POST", `/payout-batches/${seg(id)}/${action}`, { body });
export const invoiceUrl = async (id: string): Promise<string | undefined> => (await call<{ readonly url?: string } | undefined>("GET", `/payout-batches/${seg(id)}/invoice`))?.url;
export const worksheetUrl = (id: string) => apiUrl(`/payout-batches/${seg(id)}/export`, { format: "xlsx" });
export const statementUrl = (id: string, period: { from: string; to: string }, format: "pdf" | "xlsx" | "csv") => apiUrl(`/partners/${seg(id)}/statement`, { ...period, format });

export interface StatementAnswer {
  readonly totals: Readonly<Record<"commission_amount" | "gst_amount" | "tds_amount" | "payable_amount" | "paid_amount" | "outstanding_amount" | "owed_again_amount", string>>;
  readonly payments: readonly { readonly batch_id: string; readonly paid_on: string; readonly reference: string; readonly invoice_number: string; readonly paid_amount: string }[];
}
export const getStatement = (id: string, period: { from: string; to: string }, signal?: AbortSignal) => getJson<StatementAnswer>(`/partners/${seg(id)}/statement`, { ...period }, signal);

export interface ImportState {
  readonly state: "pending" | "completed" | "failed";
  readonly result?: { readonly dry_run: boolean; readonly total_count: number; readonly booked_count: number; readonly already_present_count: number; readonly failed_count: number;
    readonly errors: readonly { readonly row: number; readonly field: string; readonly message: string }[] };
}
export const importTemplateUrl = () => apiUrl("/policies/import");
export function importPolicies(file: File, dryRun: boolean): Promise<{ readonly job_id: string }> {
  const body = new FormData();
  body.append("file", file);
  return call<{ readonly job_id: string }>("POST", "/policies/import", { body, query: { dry_run: String(dryRun) } });
}
export const importState = (id: string, signal?: AbortSignal) => getJson<ImportState>(`/import-jobs/${seg(id)}`, undefined, signal);
