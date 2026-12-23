// WEB-09 tariff-board (specs/19 "## WEB-09"; doc 06 §3, §8; TAR-01 to TAR-03): the tariff admin
// calls, through WEB-02. The contract has no tariff admin operation yet, so the answers are read
// defensively: a header's id, code and dates are taken from the doc 05 column names or their short
// forms *(confirm: wire names once the contract types `/rate-cards`, `/tariff/guidelines`,
// `/tariff/insurer-overrides`)*. Content tables are shown as the server sends them; no rate, tax
// value or rule is computed or kept here.
import type { Insurer } from "@calc-v2/domain-types";
import { isPlainObject } from "@chlorofil-os/core";
import { api, isProblem } from "../../api-client";
import { type TariffCache, type TariffStatus, TARIFF_STATUSES } from "../../types/tariff-board/ref";
import { call, getJson, type Page, rowsOf } from "../common";

export type TariffKind = "rate-card" | "guideline" | "insurer-override";

export const BASES: Readonly<Record<TariffKind, string>> = {
  "rate-card": "/rate-cards",
  guideline: "/tariff/guidelines",
  "insurer-override": "/tariff/insurer-overrides",
};

/** The data key of each kind's server id (the card types' `RefData` keys). */
export const ID_KEYS: Readonly<Record<TariffKind, string>> = {
  "rate-card": "rateCardId",
  guideline: "guidelineId",
  "insurer-override": "insurerOverrideId",
};

type Raw = Readonly<Record<string, unknown>>;

export interface TariffHeader {
  readonly id: string;
  readonly code: string;
  readonly status: TariffStatus;
  readonly validFrom?: string;
  readonly validTo?: string;
  readonly checksum?: string;
  readonly createdBy?: string;
  readonly approvedBy?: string;
  readonly sourceReference?: string;
  readonly insurerId?: string;
  readonly insurerName?: string;
  readonly guidelineId?: string;
}

/** A table of a document's content: rows of plain objects, by table name. */
export type Content = Readonly<Record<string, readonly Raw[]>>;

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

function first(raw: Raw, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = text(raw[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** `valid_during` as `{from, to}`, `[from,to)` text, or the flat `valid_from` / `valid_to`. */
function validity(raw: Raw): { from?: string; to?: string } {
  const during = raw["valid_during"];
  if (isPlainObject(during)) {
    const from = text(during["from"]);
    const to = text(during["to"]);
    return { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
  }
  if (typeof during === "string") {
    const match = /^[[(]\s*([\d-]*)\s*,\s*([\d-]*)\s*[)\]]$/.exec(during);
    if (match !== null) {
      return { ...(match[1] ? { from: match[1] } : {}), ...(match[2] ? { to: match[2] } : {}) };
    }
  }
  const from = first(raw, ["valid_from", "validFrom", "effective_from"]);
  const to = first(raw, ["valid_to", "validTo"]);
  return { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
}

const opt = <K extends string>(key: K, value: string | undefined): { [P in K]?: string } =>
  (value === undefined ? {} : { [key]: value }) as { [P in K]?: string };

export function headerOf(value: unknown): TariffHeader {
  const raw: Raw = isPlainObject(value) ? value : {};
  const status = text(raw["status"]) ?? "draft";
  const { from, to } = validity(raw);
  const insurer = raw["insurer"];
  return {
    id: first(raw, ["id", "rate_card_id", "guideline_id", "insurer_override_id"]) ?? "",
    code: first(raw, ["code", "rate_card_code", "guideline_code", "override_code"]) ?? "",
    status: (TARIFF_STATUSES as readonly string[]).includes(status) ? (status as TariffStatus) : "draft",
    ...opt("validFrom", from?.slice(0, 10)),
    ...opt("validTo", to?.slice(0, 10)),
    ...opt("checksum", first(raw, ["checksum"])),
    ...opt("createdBy", first(raw, ["created_by_user_id", "created_by"])),
    ...opt("approvedBy", first(raw, ["approved_by_user_id", "approved_by"])),
    ...opt("sourceReference", first(raw, ["source_reference"])),
    ...opt("insurerId", first(raw, ["insurer_id"])),
    ...opt("insurerName", first(raw, ["insurer_name"]) ?? (isPlainObject(insurer) ? text(insurer["name"]) : undefined)),
    ...opt("guidelineId", first(raw, ["guideline_id"])),
  };
}

/** The cache a card stores for `header` (the `refresh` action's `cached`). */
export function cacheOf(header: TariffHeader): TariffCache {
  return {
    code: header.code,
    status: header.status,
    ...(header.validFrom === undefined ? {} : { validFrom: header.validFrom }),
    ...(header.validTo === undefined ? {} : { validTo: header.validTo }),
    ...(header.insurerName === undefined ? {} : { insurer: header.insurerName }),
  };
}

const isRowList = (value: unknown): value is readonly Raw[] => Array.isArray(value) && value.length > 0 && value.every(isPlainObject);

/** The content tables of a document answer: every list of objects at the top level or under `content`. */
export function contentOf(value: unknown): Content {
  if (!isPlainObject(value)) return {};
  const source = isPlainObject(value["content"]) ? value["content"] : value;
  const out: Record<string, readonly Raw[]> = {};
  for (const [key, list] of Object.entries(source)) if (isRowList(list)) out[key] = list;
  return out;
}

export async function getDoc(kind: TariffKind, id: string, signal?: AbortSignal): Promise<{ header: TariffHeader; content: Content }> {
  const raw = await getJson<unknown>(`${BASES[kind]}/${encodeURIComponent(id)}`, undefined, signal);
  return { header: headerOf(raw), content: contentOf(raw) };
}

export async function listDocs(kind: TariffKind, signal?: AbortSignal): Promise<readonly TariffHeader[]> {
  const answer = await getJson<Page<unknown> | readonly unknown[]>(BASES[kind], { "page[size]": 100 }, signal);
  return rowsOf(answer).map(headerOf);
}

/** Creates a draft (TAR-01 rule 2, TAR-02, TAR-03 rule 2). */
export async function createDraft(
  kind: TariffKind,
  input: { code: string; sourceReference: string; insurerId?: string; guidelineId?: string },
): Promise<TariffHeader> {
  const source = input.sourceReference.trim() === "" ? {} : { source_reference: input.sourceReference.trim() };
  const body =
    kind === "rate-card"
      ? { rate_card_code: input.code.trim(), ...source }
      : kind === "guideline"
        ? { guideline_code: input.code.trim(), ...source }
        : { override_code: input.code.trim(), insurer_id: input.insurerId, guideline_id: input.guidelineId, ...source };
  return headerOf(await call<unknown>("POST", BASES[kind], { body }));
}

/** Imports a CSV or XLSX file into a draft rate card (TAR-01 rule 3); the import replaces the content. */
export function importRateCard(id: string, file: File): Promise<{ rows?: number }> {
  const form = new FormData();
  form.append("file", file, file.name);
  return call<{ rows?: number }>("POST", `/rate-cards/${encodeURIComponent(id)}/import`, { body: form });
}

/**
 * Replaces a draft guideline's rules or a draft override's rows with a JSON document
 * (`{override, disclosure}` for a guideline, `{od, parameters}` for an override; TAR-02 rule 2,
 * TAR-03). *(confirm: sub-paths `/rules` and `/rows` are TAR-02's and TAR-03's reading of doc 06)*
 */
export function putRows(kind: "guideline" | "insurer-override", id: string, body: unknown): Promise<void> {
  const tail = kind === "guideline" ? "rules" : "rows";
  return call<void>("PUT", `${BASES[kind]}/${encodeURIComponent(id)}/${tail}`, { body });
}

/** One validation finding (doc 03 §10, TAR-01 `Finding`), with where it is when the server says. */
export interface Finding {
  readonly message: string;
  readonly code?: string;
  readonly table?: string;
  /** 1-based row of `table` the finding is about. */
  readonly row?: number;
  readonly field?: string;
}

export interface ValidationReport {
  readonly errors: readonly Finding[];
  readonly warnings: readonly Finding[];
  readonly checksum?: string;
}

function findingOf(value: unknown): Finding {
  if (typeof value === "string") return { message: value };
  const raw: Raw = isPlainObject(value) ? value : {};
  const row = raw["row"] ?? raw["row_number"];
  return {
    message: first(raw, ["message", "detail", "title"]) ?? first(raw, ["code"]) ?? "",
    ...opt("code", first(raw, ["code"])),
    ...opt("table", first(raw, ["table", "sheet", "target_kind"])),
    ...(typeof row === "number" ? { row } : {}),
    ...opt("field", first(raw, ["field", "cell", "key", "path"])),
  };
}

const findings = (value: unknown): readonly Finding[] => (Array.isArray(value) ? value.map(findingOf) : []);

/** Field errors `{field: [msg]}` as findings. */
function fieldFindings(errors: Readonly<Record<string, readonly string[]>> | undefined): readonly Finding[] {
  if (errors === undefined) return [];
  return Object.entries(errors).flatMap(([field, messages]) => messages.map((message) => ({ message, field })));
}

/**
 * Validates a draft (TAR-01 rule 5): the report, also when the server refuses with
 * `422 validation_failed` or `guideline_violation` (the findings then come from the problem). Any
 * other failure is thrown.
 */
export async function validateDoc(kind: TariffKind, id: string): Promise<ValidationReport> {
  try {
    const raw = await call<unknown>("POST", `${BASES[kind]}/${encodeURIComponent(id)}/validate`, { body: {} });
    const r: Raw = isPlainObject(raw) ? raw : {};
    const checksum = first(r, ["checksum"]);
    return { errors: findings(r["errors"]), warnings: findings(r["warnings"]), ...(checksum === undefined ? {} : { checksum }) };
  } catch (error) {
    if (!isProblem(error) || error.status !== 422) throw error;
    const listed = [...findings(error.extensions["findings"]), ...findings(error.extensions["rows"]), ...findings(error.extensions["violations"])];
    const errors = [...listed, ...fieldFindings(error.errors)];
    return { errors: errors.length > 0 ? errors : [{ message: error.message, code: error.code }], warnings: findings(error.extensions["warnings"]) };
  }
}

export type DiffKind = "added" | "removed" | "changed";

/** One cell of a diff (TAR-01 rule 7): absolute and percentage change as the server computed them. */
export interface DiffCell {
  readonly kind: DiffKind;
  readonly table: string;
  readonly key: string;
  readonly from?: string;
  readonly to?: string;
  readonly change?: string;
  readonly changePercent?: string;
}

const show = (value: unknown): string | undefined =>
  value === undefined || value === null ? undefined : typeof value === "string" ? value : JSON.stringify(value);

function cellOf(kind: DiffKind, value: unknown): DiffCell {
  const raw: Raw = isPlainObject(value) ? value : {};
  return {
    kind,
    table: first(raw, ["table"]) ?? "",
    key: show(raw["key"]) ?? "",
    ...opt("from", show(raw["from"] ?? raw["before"] ?? raw["old_value"])),
    ...opt("to", show(raw["to"] ?? raw["after"] ?? raw["new_value"])),
    ...opt("change", show(raw["change"] ?? raw["absolute_change"])),
    ...opt("changePercent", show(raw["change_percent"] ?? raw["percent_change"])),
  };
}

export async function diffCards(id: string, againstId: string, signal?: AbortSignal): Promise<readonly DiffCell[]> {
  const raw = await getJson<unknown>(`/rate-cards/${encodeURIComponent(id)}/diff`, { against: againstId }, signal);
  const r: Raw = isPlainObject(raw) ? raw : {};
  const list = (kind: DiffKind) => (Array.isArray(r[kind]) ? (r[kind] as unknown[]).map((c) => cellOf(kind, c)) : []);
  return [...list("changed"), ...list("added"), ...list("removed")];
}

/**
 * Publishes a validated document from `validFrom` (and, for an override, until `validTo`):
 * maker ≠ checker and a step-up (`rate_card_publish`, asked by WEB-02 through the step-up modal).
 */
export async function publishDoc(kind: TariffKind, id: string, validFrom: string, validTo?: string): Promise<TariffHeader> {
  const body = { valid_from: validFrom, ...(validTo === undefined || validTo === "" ? {} : { valid_to: validTo }) };
  return headerOf(await call<unknown>("POST", `${BASES[kind]}/${encodeURIComponent(id)}/publish`, { body }));
}

/** The insurers to pick from for an override (typed by the contract). */
export async function listInsurers(signal?: AbortSignal): Promise<readonly Insurer[]> {
  const answer = await api.get("/insurers", { query: { "page[size]": 100 }, ...(signal === undefined ? {} : { signal }) });
  return answer.data.data;
}
