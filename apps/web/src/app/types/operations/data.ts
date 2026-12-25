/**
 * WEB-08 operations: the ids, data and pure rules of the cards staff and partners work in. A card that stands for a record of
 * the server holds its id and a short summary only, so the list on the server stays the truth and a tile never waits for it.
 */
import { cardAction, type CardActionDef, isPlainObject, type JsonValue, MUTATING, type Summary, type SummaryTone } from "@chlorofil-os/core";
import { type StringKey, t } from "../../strings";

export const BOARD_TYPE = "board";
export const DESK_TYPE = "desk";
export const POLICY_TYPE = "policy-ref";
export const TOOL_TYPES = ["overview", "quote-list", "partner-list", "policy-list", "renewal-list", "commission", "payout-list", "modules"] as const;
export type ToolType = (typeof TOOL_TYPES)[number];
export const RECORD_TYPES = ["partner-ref", POLICY_TYPE, "payout-batch", "quote-ref", "import-job", "renewal-ref"] as const;
export type RecordType = (typeof RECORD_TYPES)[number];

/** `id` is empty until the record exists: the card is then its form. A policy is booked `from` a quote and may renew the policy `renews`. */
export interface RecordData {
  readonly id: string;
  readonly name: string;
  readonly text: string;
  readonly status: string;
  readonly from?: string;
  readonly renews?: string;
}
export const emptyRecord = (): RecordData => ({ id: "", name: "", text: "", status: "" });

export function isRecordData(data: unknown): data is RecordData {
  if (!isPlainObject(data)) return false;
  const { id, name, text, status, from, renews } = data as Record<string, unknown>;
  return [id, name, text, status].every((part) => typeof part === "string") && [from, renews].every((part) => part === undefined || typeof part === "string");
}

const TONES: Readonly<Record<string, SummaryTone>> = {
  draft: "neutral", pending_kyc: "warning", rejected: "danger", active: "success", inactive: "neutral", suspended: "danger", terminated: "neutral",
  booked: "success", cancelled: "neutral", approved: "warning", paid: "success", reconciled: "success", failed: "danger", reversed: "danger", checked: "info", done: "success", valid: "success", expired: "neutral", due: "warning", quoted: "info", renewed: "success", lost: "neutral",
};

/** The words of a status, by the kind of record: the same ones its list shows. */
const STATUS_WORDS: Readonly<Record<RecordType, string>> = { "partner-ref": "partners.status", "policy-ref": "policies.status", "payout-batch": "payouts.status", "quote-ref": "quotes.state", "import-job": "imports.state", "renewal-ref": "renewals.state" };

export function summarizeRecord(type: RecordType, data: RecordData): Summary {
  if (data.id === "") return { text: t("record.new"), status: { label: t("record.notSaved"), tone: "neutral" }, facts: { id: "" } };
  const label = data.status === "" ? undefined : t(`${STATUS_WORDS[type]}.${data.status}` as StringKey);
  return { text: data.text, facts: { id: data.id }, ...(label === undefined ? {} : { status: { label, tone: TONES[data.status] ?? "neutral" } }) };
}

const REFRESH = { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, text: { type: "string" }, status: { type: "string" } }, required: ["id", "name", "text", "status"] } as const;

/** Stores the id and summary the full view has read. A card never changes which record it stands for. */
export function refreshRecord(title: string): CardActionDef<RecordData> {
  return cardAction<RecordData, typeof REFRESH>({
    title, description: "Stores the id and the summary read from the server; makes no request.", inputSchema: REFRESH, annotations: MUTATING,
    run(data, { id, name, text, status }) {
      if (data.id !== "" && data.id !== id) return { data, result: { ok: false, reason: "other_record" } as JsonValue };
      return { data: { ...data, id, name, text, status }, result: { ok: true } as JsonValue };
    },
  });
}

/** What each role finds in the cards that hold its tools. */
export const BOARD_TOOLS: Readonly<Record<string, readonly string[]>> = {
  overview: ["operations", "finance", "tariff_admin", "super_admin"], "quote-list": ["operations", "finance", "tariff_admin", "super_admin"], "partner-list": ["operations", "finance", "super_admin"],
  "policy-list": ["operations", "finance", "super_admin"], "renewal-list": ["operations", "finance", "super_admin"], commission: ["operations", "finance", "super_admin"], "payout-list": ["operations", "finance", "super_admin"], modules: ["super_admin"], admin: ["super_admin"],
};
export const DESK_TOOLS: readonly ToolType[] = ["policy-list", "renewal-list", "commission", "overview"];
/** WEB-07: the desk also holds the partner's statements (`statement`, its own unit) and the policies pinned to it (OQ-84). */
export const DESK_RECORDS = ["statement", POLICY_TYPE] as const;
