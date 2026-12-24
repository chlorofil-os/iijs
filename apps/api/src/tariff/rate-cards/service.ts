// TAR-01 rate-cards, the service (specs/17 "## TAR-01" HLD "Public interface"): createDraft, importContent,
// validateCard, diffCards, publishCard, listCards, getCard, loadCard and findPublishedOn. Every call runs in the
// caller's transaction, and the routes call it. The lifecycle rules shared with
// TAR-02/03 (draft lock, validate, publish under the timeline lock) are in ../card-lifecycle.
import { Readable } from "node:stream";
import { canonicalise, diffRateCards, parseRateCard, ROUNDING_POLICIES, TariffFormatError,
  validateRateCard, type DiffEntry, type Finding, type RateCard } from "@calc-v2/calc-core";
import { sql } from "kysely";
import { z } from "zod";
import { listVehicleClasses } from "../../catalog/catalog/index.js";
import { audit } from "../../platform/audit/index.js";
import type { Principal } from "../../platform/authz/index.js";
import type { Db } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { problem } from "../../platform/http/index.js";
import { readRows, TabularFormatError, type TabularRow } from "../../platform/tabular/index.js";
import { byId, cardErrors, code, draft, headers, publishValidated, source, todayIst, validateDraft,
  type Header, type Lifecycle } from "../card-lifecycle/index.js";
import { mapImportRows } from "./import.js";
import { replaceContent, selectContent, type CardContent } from "./repository.js";

export type CardStatus = "draft" | "validated" | "published";

/** The LLD's card header. `validDuring` is in IST dates, `[from, to)`; null until published. */
export interface CardHeader {
  rateCardId: string;
  rateCardCode: string;
  status: CardStatus;
  validDuring: { from: string; to: string | null } | null;
  checksum: string | null;
  sourceReference: string | null;
  createdByUserId: string;
  approvedByUserId: string | null;
}

/** Errors keep the card a draft; warnings never block and are not stored (doc 05 §4). */
export interface ValidationReport {
  errors: Finding[];
  warnings: Finding[];
  checksum?: string;
}

export interface DiffCell {
  table: string;
  key: string;
  from?: string;
  to?: string;
  /** (to − from) / from × 100 at 3 dp, for numeric cells with a non-zero `from`. */
  change_percent?: string;
}

/** Added, removed and changed cells of `id` against `againstId`, for human sign-off (doc 03 §10 item 5). */
export interface CardDiff {
  added: DiffCell[];
  removed: DiffCell[];
  changed: DiffCell[];
}

/** A CSV or XLSX file as AP-09 hands an upload over; the extension of `fileName` names the format. */
export interface TabularFile {
  fileName?: string;
  bytes: Uint8Array;
}

export const draftInput = z.object({ rate_card_code: code, source_reference: source, ncb_transfer_enabled: z.boolean().optional(),
  rounding_policy: z.enum(ROUNDING_POLICIES).optional() });
export type DraftInput = z.infer<typeof draftInput>;

/** At most this many data rows in one import. (confirm: the specs give no limit) */
const MAX_IMPORT_ROWS = 50000;

/** The CC-03 document of a card: its header and the five content tables. */
function document(doc: Header, rows: CardContent) {
  return {
    rateCardCode: doc.code, validFrom: doc.valid_from ?? todayIst(), validTo: doc.valid_to ?? null,
    checksum: doc.checksum ?? "draft",
    bands: rows.bands.map(r => ({
      vehicleClass: r.vehicle_class_code, bandKind: r.band_kind, bandCode: r.band_code,
      lower: r.lower_bound, upper: r.upper_bound,
    })),
    ownDamageRates: rows.own_damage_rates.map(r => ({
      vehicleClass: r.vehicle_class_code, zone: r.registration_zone, powertrain: r.powertrain,
      subclass: r.tariff_subclass, ageSlab: r.vehicle_age_slab, bandCode: r.band_code, rate: r.rate_percent,
      isReviewRequired: r.is_review_required,
    })),
    thirdPartyAmounts: rows.third_party_amounts.map(r => ({
      vehicleClass: r.vehicle_class_code, component: r.premium_component, powertrain: r.powertrain,
      subclass: r.tariff_subclass, bandCode: r.band_code, tenureYears: r.tenure_years,
      amount: r.component_amount, isReviewRequired: r.is_review_required,
    })),
    parameters: rows.parameters.map(r => ({
      vehicleClass: r.vehicle_class_code, parameterKey: r.parameter_key, value: r.parameter_value, unit: r.value_unit,
    })),
    taxRules: rows.tax_rules.map(r => ({
      vehicleClass: r.vehicle_class_code, premiumLineCode: r.premium_line_code, taxGroupCode: r.tax_group_code, rate: r.rate_percent,
    })),
  };
}

export async function rateDocument(tx: Db, doc: Header) {
  return document(doc, await selectContent(tx, doc.id));
}

/** The published card on `on` for the bundle (TAR-04) and `GET /rate-cards/published`; none is 503. */
export async function publishedRate(tx: Db, on: string) {
  const [doc] = await headers(tx, "rate_card", sql`status = 'published' and valid_during @> ${on}::date`, 1);
  if (!doc?.checksum) throw problem("no_active_rate_card", { status: 503 });
  return doc;
}

/** The business code of a card, for a document that names the card it was priced with. */
export async function rateCardCode(tx: Db, id: string): Promise<string | undefined> {
  return (await headers(tx, "rate_card", sql`rate_card_id = ${id}::uuid`, 1))[0]?.code;
}

export async function rateOn(tx: Db, on: string) {
  return parseRateCard(await rateDocument(tx, await publishedRate(tx, on)));
}

/** The rate-card family of the shared lifecycle: create, content, and the CC-11 review with the canonical form. */
export const rateCardLifecycle: Lifecycle<DraftInput> = {
  kind: "rate_card", schema: draftInput,
  async create(tx, input, maker) {
    const row = await tx.insertInto("tariff.cards").values({
      rate_card_code: input.rate_card_code, source_reference: input.source_reference ?? null,
      is_ncb_transfer_enabled: input.ncb_transfer_enabled ?? false,
      rounding_policy: input.rounding_policy ?? null, created_by_user_id: maker,
    }).returning("rate_card_id").executeTakeFirstOrThrow();
    return row.rate_card_id;
  },
  content: (tx, doc) => selectContent(tx, doc.id),
  async review(tx, doc) {
    const card = parseRateCard(await rateDocument(tx, doc));
    return { report: validateRateCard(card), canonical: canonicalise(card, {
      ncbTransferEnabled: doc.ncb_transfer_enabled === true,
      ...(doc.rounding_policy ? { rounding: doc.rounding_policy } : {}),
    }) };
  },
};

function cardHeader(doc: Header): CardHeader {
  return {
    rateCardId: doc.id, rateCardCode: doc.code, status: doc.status,
    validDuring: doc.valid_from ? { from: doc.valid_from, to: doc.valid_to ?? null } : null,
    checksum: doc.checksum ?? null, sourceReference: doc.source_reference ?? null,
    createdByUserId: doc.created_by_user_id, approvedByUserId: doc.approved_by_user_id ?? null,
  };
}

/** The file → rows (AP-17, a stream); an unreadable file is `validation_failed`, nothing is written. */
async function readFile(file: TabularFile): Promise<TabularRow[]> {
  const format = file.fileName?.toLowerCase().split(".").at(-1);
  if (format !== "csv" && format !== "xlsx") throw problem("unsupported_media_type");
  const rows: TabularRow[] = [];
  try {
    for await (const row of readRows(Readable.from([Buffer.from(file.bytes)]), format)) {
      if (rows.length >= MAX_IMPORT_ROWS) throw new TabularFormatError(row.rowNumber, "Too many rows in one import");
      rows.push(row);
    }
  } catch (error) {
    const message = error instanceof TabularFormatError ? error.message : "Could not read this spreadsheet";
    throw problem("validation_failed", { errors: { file: [message] } });
  }
  return rows;
}

function cardDiff(entries: DiffEntry[], before: Header, after: Header): CardDiff {
  const all = [...entries];
  for (const key of ["rounding_policy", "ncb_transfer_enabled"] as const) {
    if (before[key] !== after[key]) all.push({ table: "cards", key,
      from: String(before[key] ?? "default"), to: String(after[key] ?? "default") });
  }
  const cells: DiffCell[] = all.map(({ changePercent, ...entry }) => ({ ...entry,
    ...(changePercent === undefined ? {} : { change_percent: changePercent }) }));
  return { added: cells.filter(c => c.from === undefined), removed: cells.filter(c => c.to === undefined),
    changed: cells.filter(c => c.from !== undefined && c.to !== undefined) };
}

export interface RateCardService {
  /** Behaviour 2: a `draft` header created by `actor`; `rate_card_code` is unique. */
  createDraft(tx: Db, input: DraftInput, actor: Principal): Promise<CardHeader>;
  /** Behaviour 3: draft only; replaces the whole content in the caller's transaction. */
  importContent(tx: Db, id: string, file: TabularFile, actor: Principal): Promise<{ rows: number }>;
  /** Behaviour 5: errors keep the card a draft; without errors the checksum is stored and it is `validated`. */
  validateCard(tx: Db, id: string, actor: Principal): Promise<ValidationReport>;
  /** Behaviour 7: cell by cell on primary key, in any status. */
  diffCards(tx: Db, id: string, againstId: string): Promise<CardDiff>;
  /** Behaviour 8: validated only, `actor` ≠ creator, checksum taken again, predecessor closed at `validFrom`. */
  publishCard(tx: Db, id: string, validFrom: string, actor: Principal): Promise<CardHeader>;
  listCards(tx: Db, filter?: { status?: CardStatus }): Promise<CardHeader[]>;
  getCard(tx: Db, id: string): Promise<CardHeader & { content: CardContent }>;
  /** Behaviour 10: the CC-03 in-memory document. */
  loadCard(tx: Db, id: string): Promise<RateCard>;
  /** Behaviour 10: the published card whose `valid_during` holds `date` (at most one), else null. */
  findPublishedOn(tx: Db, date: string): Promise<CardHeader | null>;
}

/**
 * The service as AP-00 builds it. A factory because `publishCard` publishes `RateCardPublished` through AP-08.
 * (confirm: the LLD writes the functions free-standing and does not say how they get the event bus.)
 * The step-up and the role are the guards of the routes (IAM-09, AP-18); the service checks the card rules.
 */
export function createRateCardService({ events }: { events: Events }): RateCardService {
  return {
    createDraft: (tx, input, actor) => cardErrors(async () => {
      const parsed = draftInput.safeParse(input);
      if (!parsed.success) throw problem("validation_failed", { errors: { content: [parsed.error.message] } });
      const id = await rateCardLifecycle.create(tx, parsed.data, actor.userId);
      await audit(tx, { action: "rate_card_created", entityType: "rate_card", entityId: id });
      return cardHeader(await byId(tx, "rate_card", id));
    }),

    // `actor` is who fills the draft (staff, or the AI-2 job, doc 13 §9); the audit entry takes the transaction's.
    importContent: (tx, id, file, _actor) => cardErrors(async () => {
      const rows = await readFile(file);
      const doc = await draft(tx, "rate_card", id);
      const mapped = mapImportRows(rows, new Set((await listVehicleClasses(tx)).map(c => c.code)));
      if (!mapped.ok) throw problem("validation_failed", { errors: mapped.errors });
      try {
        // Reject duplicate primary keys and malformed values before replacing any rows.
        parseRateCard(document(doc, mapped.content));
      } catch (error) {
        if (error instanceof TariffFormatError) throw problem("validation_failed", { errors: { file: [error.message] } });
        throw error;
      }
      await replaceContent(tx, id, mapped.content);
      await audit(tx, { action: "rate_card_imported", entityType: "rate_card", entityId: id, metadata: { rows: mapped.rows } });
      return { rows: mapped.rows };
    }),

    validateCard: (tx, id) => cardErrors(() => validateDraft(tx, rateCardLifecycle, id)),

    diffCards: (tx, id, againstId) => cardErrors(async () => {
      const against = againstId.toLowerCase();
      // Share locks keep both cards stable against a concurrent import without blocking other readers; taken in
      // id order so two diffs of the same pair cannot deadlock.
      const docs = new Map<string, Header>();
      for (const key of [...new Set([id.toLowerCase(), against])].sort()) docs.set(key, await byId(tx, "rate_card", key, "share"));
      const before = docs.get(against);
      const after = docs.get(id.toLowerCase());
      if (!before || !after) throw problem("not_found");
      const a = parseRateCard(await rateDocument(tx, before));
      const b = parseRateCard(await rateDocument(tx, after));
      return cardDiff(diffRateCards(a, b), before, after);
    }),

    publishCard: (tx, id, validFrom, actor) => cardErrors(async () =>
      cardHeader(await publishValidated(tx, events, rateCardLifecycle, id, actor.userId, validFrom))),

    listCards: async (tx, filter = {}) =>
      (await headers(tx, "rate_card", filter.status ? sql`status = ${filter.status}` : sql`true`)).map(cardHeader),

    getCard: async (tx, id) => {
      const doc = await byId(tx, "rate_card", id, "share");
      return { ...cardHeader(doc), content: await selectContent(tx, doc.id) };
    },

    // (confirm: behaviour 10 asks for one repeatable-read transaction; the caller owns the transaction, so the
    // header is share-locked instead, which keeps the five tables stable against an import while they are read.)
    loadCard: async (tx, id) => parseRateCard(await rateDocument(tx, await byId(tx, "rate_card", id, "share"))),

    findPublishedOn: async (tx, date) => {
      const [doc] = await headers(tx, "rate_card", sql`status = 'published' and valid_during @> ${date}::date`, 1);
      return doc ? cardHeader(doc) : null;
    },
  };
}
