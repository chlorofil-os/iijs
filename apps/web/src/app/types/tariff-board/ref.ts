// WEB-09 tariff-board (specs/19 "## WEB-09"; doc 13 §5 "Tariff board"): the pure parts shared by
// the three domain-backed tariff types (`rate-card`, `guideline`, `insurer-override`). The `*-ref`
// rule (WEB-07 behaviour 2): a card holds the server id and a cached display summary only;
// `summarize` reads the cache and never fetches; the full view fetches through WEB-02 and stores
// what it read with the pure `refresh` action. No rate, tax value or rule is ever held in a card.
import { cardAction, type CardActionDef, type CardTypeDef, isPlainObject, type JsonValue, MUTATING, type Summary, type SummaryTone } from "@chlorofil-os/core";
import { type StringKey, t } from "../../strings";

/** The lifecycle of doc 03 §10 / TAR-01 rule 1; active and retired are derived, never stored. */
export type TariffStatus = "draft" | "validated" | "published";
export const TARIFF_STATUSES: readonly TariffStatus[] = ["draft", "validated", "published"];

/** The cached display summary of a tariff card. Dates are IST calendar dates `YYYY-MM-DD`. */
export interface TariffCache {
  readonly code: string;
  readonly status: TariffStatus;
  readonly validFrom?: string;
  /** End of `valid_during` (exclusive) when the server has closed it. */
  readonly validTo?: string;
  /** Insurer display name (insurer overrides only). */
  readonly insurer?: string;
}

/** The data of a tariff card: its server id under `K` and the cache. An empty id: not created yet. */
export type RefData<K extends string> = { readonly [P in K]: string } & { readonly cached: TariffCache };

/** What a published card is on a date: derived from `valid_during` (TAR-01 rule 1). */
export type Phase = TariffStatus | "scheduled" | "active" | "retired";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Today's IST date (`YYYY-MM-DD`) at `nowIso`. */
export function istDate(nowIso: string): string {
  const ms = Date.parse(nowIso);
  return new Date((Number.isNaN(ms) ? 0 : ms) + 330 * 60_000).toISOString().slice(0, 10);
}

export function phaseOf(cache: TariffCache, today: string): Phase {
  if (cache.status !== "published") return cache.status;
  if (cache.validFrom !== undefined && today < cache.validFrom) return "scheduled";
  if (cache.validTo !== undefined && today >= cache.validTo) return "retired";
  return "active";
}

const PHASE_TONES: Readonly<Record<Phase, SummaryTone>> = {
  draft: "neutral",
  validated: "info",
  published: "success",
  scheduled: "info",
  active: "success",
  retired: "neutral",
};

export const PHASE_TEXTS: Readonly<Record<Phase, StringKey>> = {
  draft: "tariff.phase.draft",
  validated: "tariff.phase.validated",
  published: "tariff.phase.published",
  scheduled: "tariff.phase.scheduled",
  active: "tariff.phase.active",
  retired: "tariff.phase.retired",
};

export function isTariffCache(value: unknown): value is TariffCache {
  if (!isPlainObject(value)) return false;
  const { code, status, validFrom, validTo, insurer } = value as Record<string, unknown>;
  return (
    typeof code === "string" &&
    typeof status === "string" &&
    (TARIFF_STATUSES as readonly string[]).includes(status) &&
    (validFrom === undefined || (typeof validFrom === "string" && DATE.test(validFrom))) &&
    (validTo === undefined || (typeof validTo === "string" && DATE.test(validTo))) &&
    (insurer === undefined || typeof insurer === "string")
  );
}

/** `isValid` of a ref type: the id under `idKey` and the cache, nothing else is required. */
export function isRefData<K extends string>(idKey: K, data: unknown): data is RefData<K> {
  return isPlainObject(data) && typeof (data as Record<string, unknown>)[idKey] === "string" && isTariffCache((data as Record<string, unknown>)["cached"]);
}

export function emptyRefData<K extends string>(idKey: K): RefData<K> {
  return { [idKey]: "", cached: { code: "", status: "draft" } } as RefData<K>;
}

/** The summary of a ref card from its cache only (pure; `env.now` gives the derived phase). */
export function summarizeRef(cache: TariffCache, id: string, nowIso: string, kind: string): Summary {
  if (id === "") return { text: t("tariff.notCreated"), status: { label: t("tariff.phase.new"), tone: "neutral" } };
  const today = istDate(nowIso);
  const phase = phaseOf(cache, today);
  const parts = [cache.code, cache.insurer, cache.validFrom === undefined ? undefined : `${t("tariff.from")} ${cache.validFrom}`].filter(
    (p): p is string => p !== undefined && p !== "",
  );
  return {
    text: parts.join(" · ").slice(0, 140),
    status: { label: t(PHASE_TEXTS[phase]), tone: PHASE_TONES[phase] },
    facts: { kind, status: cache.status, phase, code: cache.code, ...(cache.validFrom === undefined ? {} : { validFrom: cache.validFrom }) },
    // A scheduled card turns active on its start date: recompute then (IST midnight).
    ...(phase === "scheduled" && cache.validFrom !== undefined ? { wakeAt: `${cache.validFrom}T00:00:00+05:30` } : {}),
    ...(phase === "active" && cache.validTo !== undefined ? { wakeAt: `${cache.validTo}T00:00:00+05:30` } : {}),
  };
}

const CACHE_SCHEMA = {
  type: "object",
  properties: {
    code: { type: "string" },
    status: { type: "string", enum: ["draft", "validated", "published"] },
    validFrom: { type: "string" },
    validTo: { type: "string" },
    insurer: { type: "string" },
  },
  required: ["code", "status"],
} as const;

const REFRESH_INPUT = {
  type: "object",
  properties: { id: { type: "string" }, cached: CACHE_SCHEMA },
  required: ["id", "cached"],
} as const;

/**
 * The pure `refresh` action of a ref type: stores the id and the summary the view fetched. It
 * attaches a card that has no id yet; on a card that has one, an other id is refused (a card never
 * changes which server document it names).
 */
export function refreshAction<K extends string>(idKey: K, title: string): CardActionDef<RefData<K>> {
  return cardAction<RefData<K>, typeof REFRESH_INPUT>({
    title,
    description: "Stores the server id and the summary fetched from the domain API (no network call).",
    inputSchema: REFRESH_INPUT,
    annotations: MUTATING,
    run(data, args) {
      const current = data[idKey];
      if (current !== "" && current !== args.id) return { data, result: { ok: false, reason: "other_id" } };
      const cached: TariffCache = {
        code: args.cached.code,
        status: args.cached.status,
        ...(args.cached.validFrom === undefined ? {} : { validFrom: args.cached.validFrom }),
        ...(args.cached.validTo === undefined ? {} : { validTo: args.cached.validTo }),
        ...(args.cached.insurer === undefined ? {} : { insurer: args.cached.insurer }),
      };
      return { data: { ...data, [idKey]: args.id, cached } as RefData<K>, result: { ok: true } as JsonValue };
    },
  });
}

/** A ref type's definition from its id key, wording and views (the views are loaded lazily). */
export function refTypeDef<K extends string>(opts: {
  readonly type: string;
  readonly idKey: K;
  readonly label: string;
  readonly icon: string;
  readonly refreshTitle: string;
  readonly full: CardTypeDef<RefData<K>>["views"]["full"];
  readonly thumbnail: CardTypeDef<RefData<K>>["views"]["thumbnail"];
}): CardTypeDef<RefData<K>> {
  const { type, idKey } = opts;
  return {
    type,
    label: opts.label,
    icon: { name: opts.icon },
    defaultData: () => emptyRefData(idKey),
    isValid: (data: unknown): data is RefData<K> => isRefData(idKey, data),
    acceptsChildren: false,
    // (confirm: doc 13 §5 lets the tariff types live under `tariff-root` only; until a tariff board
    // workspace mounts with that root (WEB-01 mounts one root type), they may also sit in a book.)
    summarize: (data, _children, env) => summarizeRef(data.cached, data[idKey], env.now, type),
    describe: (data) =>
      data[idKey] === ""
        ? `${opts.label} not created yet`
        : `${opts.label} ${data.cached.code}: ${data.cached.status}${data.cached.validFrom === undefined ? "" : ` from ${data.cached.validFrom}`}`,
    actions: { refresh: refreshAction(idKey, opts.refreshTitle) },
    // A copy would name the same server document twice; a delete deletes nothing on the server.
    controls: { copy: "never" },
    views: { thumbnail: opts.thumbnail, full: opts.full },
  };
}
