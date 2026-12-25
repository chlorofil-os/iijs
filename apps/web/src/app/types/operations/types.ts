/** WEB-08 operations: the card types. `board` and `desk` hold tools, a tool holds the records opened from it, a quote the policy booked from it. */
import { type CardTypeDef, isPlainObject, LINK_TYPE, TRASH_TYPE } from "@chlorofil-os/core";
import { NOTE_TYPE } from "@chlorofil-os/react";
import { type StringKey, t, tf } from "../../strings";
import { BOARD_TOOLS, BOARD_TYPE, DESK_RECORDS, DESK_TOOLS, DESK_TYPE, emptyRecord, isRecordData, type RecordData, type RecordType, refreshRecord, summarizeRecord, type ToolType } from "./data";

const thumbnail = () => import("../../views/operations/Thumbnail");
type Empty = Readonly<Record<string, unknown>>;

function container(type: string, icon: string, tools: readonly string[]): CardTypeDef<Empty> {
  return {
    type, label: t(`card.${type}` as StringKey), icon: { name: icon }, defaultData: () => ({}), isValid: (data): data is Empty => isPlainObject(data), acceptsChildren: [...tools, NOTE_TYPE, LINK_TYPE, TRASH_TYPE], defaultChildType: NOTE_TYPE,
    maxPerParent: 1, summarize: () => ({ text: t(`card.${type}.text` as StringKey) }), describe: () => t(`card.${type}.text` as StringKey), controls: { copy: "never", delete: "never" }, suggestTitle: () => t(`card.${type}` as StringKey),
    views: { thumbnail, full: () => import("../../views/operations/Holder") },
  };
}

function tool(type: ToolType, icon: string, holds: readonly RecordType[], full: CardTypeDef<Empty>["views"]["full"]): CardTypeDef<Empty> {
  return {
    type, label: t(`card.${type}` as StringKey), icon: { name: icon }, defaultData: () => ({}), isValid: (data): data is Empty => isPlainObject(data), acceptsChildren: holds.length === 0 ? false : [...holds], ...(holds[0] === undefined ? {} : { defaultChildType: holds[0] }),
    allowedParents: [BOARD_TYPE, DESK_TYPE], maxPerParent: 1, summarize: (_data, children) => ({ text: t(`card.${type}.text` as StringKey), ...(children.length === 0 ? {} : { metrics: [{ label: t("record.open"), value: children.length }] }) }),
    describe: () => t(`card.${type}.text` as StringKey), controls: { copy: "never", delete: "never" }, suggestTitle: () => t(`card.${type}` as StringKey), views: { thumbnail, full },
  };
}

function record(type: RecordType, icon: string, parents: readonly string[], full: CardTypeDef<RecordData>["views"]["full"], holds: readonly string[] = []): CardTypeDef<RecordData> {
  const label = t(`card.${type}` as StringKey);
  return {
    type, label, icon: { name: icon }, defaultData: emptyRecord, isValid: isRecordData, acceptsChildren: holds.length === 0 ? false : [...holds], ...(holds[0] === undefined ? {} : { defaultChildType: holds[0] }), allowedParents: [...parents],
    summarize: (data) => summarizeRecord(type, data), describe: (data) => (data.id === "" ? `${label}, not saved yet` : `${label} ${data.name}: ${data.status}`),
    suggestTitle: ({ data }) => (isRecordData(data) && data.name !== "" ? data.name : tf("record.newTitle", { what: label })), actions: { refresh: refreshRecord(`Refresh ${label.toLowerCase()}`) }, controls: { copy: "never" }, views: { thumbnail, full },
  };
}

export const operationTypes = (): readonly CardTypeDef<never>[] => [
  container(BOARD_TYPE, "briefcase", Object.keys(BOARD_TOOLS)), container(DESK_TYPE, "handshake", [...DESK_TOOLS, ...DESK_RECORDS]),
  tool("overview", "layout-dashboard", [], () => import("../../views/operations/cards").then((m) => m.overview)),
  tool("quote-list", "file-text", ["quote-ref"], () => import("../../views/operations/cards").then((m) => m.quotes)),
  tool("partner-list", "users", ["partner-ref"], () => import("../../views/operations/cards").then((m) => m.partners)),
  tool("policy-list", "shield-check", ["policy-ref", "import-job"], () => import("../../views/operations/cards").then((m) => m.policies)),
  tool("renewal-list", "calendar-clock", ["renewal-ref"], () => import("../../views/operations/cards").then((m) => m.renewals)),
  tool("commission", "percent", [], () => import("../../views/operations/cards").then((m) => m.commission)),
  tool("payout-list", "wallet", ["payout-batch"], () => import("../../views/operations/cards").then((m) => m.payouts)),
  tool("modules", "toggle-right", [], () => import("../../views/operations/cards").then((m) => m.modules)),
  record("partner-ref", "user", ["partner-list"], () => import("../../views/operations/cards").then((m) => m.partner)),
  record("policy-ref", "shield-check", ["policy-list", "quote-ref", "book", "renewal-ref", DESK_TYPE], () => import("../../views/operations/cards").then((m) => m.policy)),
  record("payout-batch", "banknote", ["payout-list"], () => import("../../views/operations/cards").then((m) => m.payout)),
  record("quote-ref", "file-text", ["quote-list"], () => import("../../views/operations/cards").then((m) => m.quote), ["policy-ref"]),
  record("renewal-ref", "calendar-clock", ["renewal-list"], () => import("../../views/operations/cards").then((m) => m.renewal), ["quote", "policy-ref"]),
  record("import-job", "upload", ["policy-list"], () => import("../../views/operations/cards").then((m) => m.importJob)),
] as unknown as readonly CardTypeDef<never>[];
