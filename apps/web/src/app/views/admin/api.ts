// WEB-10 admin (specs/19 "## WEB-10"; doc 06 §7, §8): the administration calls, through WEB-02.
// The contract has none of these operations yet (only `/insurers` list is typed), so the shapes
// below follow doc 06 and the doc 05 column names *(confirm: replace with DT-01 aliases when the
// contract has them)*. An admin never sets or sees a credential: no call carries one.
import type { Insurer } from "@calc-v2/domain-types";
import { api, apiUrl } from "../../api-client";
import { call, getJson, type Page, pageQuery, rowsOf } from "../common";

type Raw = Readonly<Record<string, unknown>>;

/** The roles of `iam.user_roles` (doc 05). */
export const ROLES = ["customer", "agent", "partner", "operations", "finance", "tariff_admin", "super_admin"] as const;
export type RoleName = (typeof ROLES)[number];

export interface UserRow {
  readonly id: string;
  readonly full_name: string;
  readonly mobile_number?: string | null;
  readonly email_address?: string | null;
  readonly status: string;
  readonly roles: readonly string[];
  readonly created_at?: string;
}

type UserAnswer = Omit<UserRow, "id"> & { readonly user_id: string };
const userRow = ({ user_id: id, ...user }: UserAnswer): UserRow => ({ id, ...user });

export async function listUsers(q: string, after: string | undefined, signal?: AbortSignal): Promise<Page<UserRow>> {
  const page = await getJson<Page<UserAnswer>>("/users", { ...pageQuery(50, after), "filter[q]": q.trim() === "" ? undefined : q.trim() }, signal);
  return { ...page, data: page.data.map(userRow) };
}

/** Invites a user (status `invited`; the server sends the invite link). Step-up `user_admin`. */
export async function inviteUser(input: { full_name: string; mobile_number: string; email_address: string; roles: readonly string[] }): Promise<UserRow> {
  const body = {
    full_name: input.full_name.trim(),
    ...(input.mobile_number.trim() === "" ? {} : { mobile: input.mobile_number.trim() }),
    ...(input.email_address.trim() === "" ? {} : { email: input.email_address.trim() }),
    roles: input.roles,
  };
  return userRow(await call<UserAnswer>("POST", "/users", { body }));
}

/** Replaces a user's roles. Step-up `user_admin`. (confirm: PATCH with the whole role list) */
export function setRoles(id: string, roles: readonly string[]): Promise<{ readonly roles: readonly string[] }> {
  return call<{ readonly roles: readonly string[] }>("PATCH", `/users/${encodeURIComponent(id)}/roles`, { body: { roles } });
}

/** Disables a user; the server revokes all of the user's sessions. Step-up `user_admin`. */
export function disableUser(id: string, reason: string): Promise<void> {
  return call<void>("POST", `/users/${encodeURIComponent(id)}/disable`, { body: { reason } });
}

/** A row of `iam.method_policies` (doc 05): per role, or per step-up action. Intervals as ISO-8601 durations or Postgres text. */
export interface MethodPolicy {
  readonly id: string;
  readonly policy_scope: "role" | "action";
  readonly subject_name: string;
  readonly primary_authentication_methods?: readonly string[];
  readonly recommended_authentication_methods?: readonly string[];
  readonly is_multi_factor_required?: boolean;
  readonly second_factor_methods?: readonly string[];
  readonly session_max_age_seconds?: number | null;
  readonly session_idle_max_age_seconds?: number | null;
  readonly step_up_window_seconds?: number | null;
}

export const PRIMARY_METHODS = ["otp_sms", "otp_whatsapp", "magic_link", "passkey", "oauth"] as const;
export const SECOND_METHODS = ["passkey", "totp"] as const;

export async function listPolicies(signal?: AbortSignal): Promise<readonly MethodPolicy[]> {
  return rowsOf(await getJson<Page<MethodPolicy> | readonly MethodPolicy[]>("/auth-policies", undefined, signal));
}

/** Changes one policy row. Super admin, step-up, audited (`method_policy_changed`). */
export function patchPolicy({ id }: MethodPolicy, changes: Partial<MethodPolicy>): Promise<MethodPolicy> {
  return call<MethodPolicy>("PATCH", `/auth-policies/${encodeURIComponent(id)}`, { body: changes });
}

/** The site settings by key. */
export async function getSettings(signal?: AbortSignal): Promise<Readonly<Record<string, unknown>>> {
  const rows = rowsOf(await getJson<Page<{ readonly key: string; readonly value: unknown }>>("/settings", undefined, signal));
  return Object.fromEntries(rows.map(({ key, value }) => [key, value]));
}

/** Writes the changed settings only. Super admin, audited. */
export function patchSettings(changes: Readonly<Record<string, unknown>>): Promise<unknown> {
  return call<unknown>("PATCH", "/settings", { body: changes });
}

/** The admin insurer list, inactive ones included (typed by the contract; `is_active` read loosely). */
export type AdminInsurer = Insurer & { readonly is_active?: boolean };

export async function listAllInsurers(signal?: AbortSignal): Promise<readonly AdminInsurer[]> {
  const answer = await api.get("/insurers", { query: { include_inactive: true, "page[size]": 100 }, ...(signal === undefined ? {} : { signal }) });
  return answer.data.data;
}

export function addInsurer(input: { name: string; slug: string; lobs: readonly string[] }): Promise<AdminInsurer> {
  return call<AdminInsurer>("POST", "/insurers", { body: { name: input.name.trim(), slug: input.slug.trim(), lobs: input.lobs } });
}

/** Renames (the slug never changes), sets lines of business or the active flag. */
export function patchInsurer(id: string, changes: { name?: string; lobs?: readonly string[]; is_active?: boolean }): Promise<AdminInsurer> {
  return call<AdminInsurer>("PATCH", `/insurers/${encodeURIComponent(id)}`, { body: changes });
}

export function uploadLogo(id: string, file: File): Promise<unknown> {
  const form = new FormData();
  form.append("file", file, file.name);
  return call<unknown>("POST", `/insurers/${encodeURIComponent(id)}/logo`, { body: form });
}

/** A row of `platform.audit_log` (field names for PII fields, never values). */
export interface AuditRow {
  readonly audit_log_id: string | number;
  readonly occurred_at: string;
  readonly actor_user_id?: string | null;
  readonly actor_role_name?: string | null;
  readonly action_name: string;
  readonly entity_type: string;
  readonly entity_id?: string | null;
  readonly field_changes?: unknown;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly request_id?: string | null;
}

export interface AuditFilter {
  readonly actor: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly action: string;
  readonly from: string;
  readonly to: string;
}

const blank = (value: string): string | undefined => (value.trim() === "" ? undefined : value.trim());

/** The instant at which a day begins in India, `plus` days on; undefined for an empty date. */
const dayStart = (date: string, plus: number): string | undefined => (date === "" ? undefined : new Date(Date.parse(`${date}T00:00:00+05:30`) + plus * 86_400_000).toISOString());

export function listAudit(filter: AuditFilter, after: string | undefined, signal?: AbortSignal): Promise<Page<AuditRow>> {
  return getJson<Page<AuditRow>>(
    "/audit-log",
    {
      ...pageQuery(50, after),
      actor_user_id: blank(filter.actor),
      entity_type: blank(filter.entityType),
      entity_id: blank(filter.entityId),
      action: blank(filter.action),
      from: dayStart(filter.from, 0),
      to: dayStart(filter.to, 1),
    },
    signal,
  );
}

/** The period every tile and report reads (one selector, specs/19 WEB-10 behaviour 6). IST dates. */
export interface Period {
  readonly from: string;
  readonly to: string;
}

/** One KPI tile of a dashboard. Values are strings as the server sends them (money stays a string). */
export interface Tile {
  readonly key: string;
  readonly label: string;
  readonly value: string | number;
  readonly unit?: "amount" | "count" | "percent";
}

/** One trend of a dashboard: values per period bucket. */
export interface Series {
  readonly key: string;
  readonly label: string;
  readonly unit?: "amount" | "count" | "percent";
  readonly points: readonly { readonly period: string; readonly value: string | number }[];
}

export interface Dashboard {
  readonly tiles: readonly Tile[];
  readonly series: readonly Series[];
}

/**
 * The dashboards (`GET /dashboard/{name}`). (confirm: doc 06 §8 says `/dashboard/*` KPI endpoints
 * without names or shape; `{tiles, series}` per dashboard is assumed.)
 */
export const DASHBOARDS = ["business", "quotes", "finance"] as const;
export type DashboardName = (typeof DASHBOARDS)[number];

export async function getDashboard(name: DashboardName, period: Period, signal?: AbortSignal): Promise<Dashboard> {
  const raw = (await getJson<Partial<Dashboard> | null>(`/dashboard/${name}`, { from: period.from, to: period.to }, signal)) ?? {};
  return { tiles: raw.tiles ?? [], series: raw.series ?? [] };
}

/** The reports of doc 06 §7 (`GET /reports/{name}`). */
export const REPORTS = ["business-summary", "commission-register", "tds-register", "gst-register", "kyc-expiry", "renewals-due", "quote-funnel", "duplicate-policies"] as const;
export type ReportName = (typeof REPORTS)[number];

export interface ReportPage {
  readonly columns: readonly { readonly key: string; readonly label: string }[];
  readonly rows: readonly Raw[];
  readonly next?: string;
}

export async function getReport(name: ReportName, period: Period, after: string | undefined, signal?: AbortSignal): Promise<ReportPage> {
  const raw = await getJson<(Page<Raw> & { columns?: readonly { key: string; label: string }[] }) | readonly Raw[]>(
    `/reports/${name}`,
    { from: period.from, to: period.to, ...pageQuery(100, after) },
    signal,
  );
  const rows = rowsOf(raw);
  const declared = Array.isArray(raw) ? undefined : (raw as { columns?: readonly { key: string; label: string }[] }).columns;
  const columns = declared ?? Object.keys(rows[0] ?? {}).map((key) => ({ key, label: key }));
  const next = Array.isArray(raw) ? undefined : ((raw as Page<Raw>).meta?.next ?? undefined);
  return { columns, rows, ...(next === undefined || next === null ? {} : { next }) };
}

/** The server-generated export of a report, opened as a download (the session cookie goes with it). */
export function reportExportUrl(name: ReportName, period: Period, format: "xlsx" | "csv"): string {
  return apiUrl(`/reports/${name}`, { from: period.from, to: period.to, format });
}
