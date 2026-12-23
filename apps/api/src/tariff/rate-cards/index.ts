// TAR-01. The same projection and validation are used for draft review and for published bundles.
import { Readable } from "node:stream";
import { canonicalise, diffRateCards, parseRateCard, ROUNDING_POLICIES, TariffFormatError,
  validateRateCard, type DiffEntry } from "@calc-v2/calc-core";
import { sql } from "kysely";
import { z } from "zod";
import { listVehicleClasses } from "../../catalog/catalog/index.js";
import { audit } from "../../platform/audit/index.js";
import { accessFor, actorOf } from "../../platform/authz/index.js";
import type { Db } from "../../platform/db/index.js";
import type { Documents } from "../../platform/documents/index.js";
import { isoDate, problem, route } from "../../platform/http/index.js";
import { readRows, TabularFormatError, type TabularRow } from "../../platform/tabular/index.js";
import { byId, code, draft, headers, idParam, lifecycleRoutes, source, todayIst, transaction,
  type Header, type TariffDeps } from "../card-lifecycle/index.js";
import { mapImportRows } from "./import.js";
import { replaceContent, selectContent, type CardContent } from "./repository.js";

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

const schema = z.object({ rate_card_code: code, source_reference: source, ncb_transfer_enabled: z.boolean().optional(),
  rounding_policy: z.enum(ROUNDING_POLICIES).optional() });

async function readFile(upload: { fileName?: string; bytes: Uint8Array }): Promise<TabularRow[]> {
  const format = upload.fileName?.toLowerCase().split(".").at(-1);
  if (format !== "csv" && format !== "xlsx") throw problem("unsupported_media_type");
  const rows: TabularRow[] = [];
  try {
    for await (const row of readRows(Readable.from([Buffer.from(upload.bytes)]), format)) {
      if (rows.length >= 50000) throw new TabularFormatError(row.rowNumber, "Too many rows in one import");
      rows.push(row);
    }
  } catch (error) {
    const message = error instanceof TabularFormatError ? error.message : "Could not read this spreadsheet";
    throw problem("validation_failed", { errors: { file: [message] } });
  }
  return rows;
}

function diff(entries: DiffEntry[], before: Header, after: Header) {
  for (const key of ["rounding_policy", "ncb_transfer_enabled"] as const) {
    if (before[key] !== after[key]) entries.push({ table: "cards", key,
      from: String(before[key] ?? "default"), to: String(after[key] ?? "default") });
  }
  const cells = entries.map(({ changePercent, ...entry }) => ({ ...entry,
    ...(changePercent === undefined ? {} : { change_percent: changePercent }) }));
  return { added: cells.filter(c => c.from === undefined), removed: cells.filter(c => c.to === undefined),
    changed: cells.filter(c => c.from !== undefined && c.to !== undefined) };
}

export function rateCardRoutes(deps: TariffDeps & { documents: Pick<Documents, "readUpload"> }) {
  const { db, documents } = deps;
  const active = "/rate-cards/published";
  const upload = "/rate-cards/:id/import";
  const changes = "/rate-cards/:id/diff";
  return [
    ...lifecycleRoutes(deps, {
      kind: "rate_card", schema,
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
    }),
    route({ method: "GET", path: active, access: accessFor("GET", active), query: z.object({ on: isoDate.optional() }),
      handler: ({ request, query }) => transaction(db, actorOf(request), tx => publishedRate(tx, query.on ?? todayIst())) }),
    route({ method: "POST", path: upload, upload: true, access: accessFor("POST", upload),
      handler: async ({ request, params }) => {
        const id = idParam(params);
        const rows = await readFile(await documents.readUpload(request));
        return transaction(db, actorOf(request), async tx => {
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
        });
      } }),
    route({ method: "GET", path: changes, access: accessFor("GET", changes), query: z.object({ against: z.uuid() }),
      handler: ({ request, params, query }) => transaction(db, actorOf(request), async tx => {
        const id = idParam(params);
        // Share locks keep both cards stable against a concurrent import without blocking other readers.
        const docs = new Map<string, Header>();
        for (const key of [...new Set([id, query.against.toLowerCase()])].sort()) docs.set(key, await byId(tx, "rate_card", key, "share"));
        const before = docs.get(query.against.toLowerCase());
        const after = docs.get(id);
        if (!before || !after) throw problem("not_found");
        const a = parseRateCard(await rateDocument(tx, before));
        const b = parseRateCard(await rateDocument(tx, after));
        return diff(diffRateCards(a, b), before, after);
      }) }),
  ];
}
