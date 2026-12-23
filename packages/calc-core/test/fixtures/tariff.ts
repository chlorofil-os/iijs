// CC-13 vectors: the rate cards and guidelines the suites price on (specs/15 "## CC-13" LLD, test/fixtures/).
//
// (confirm) The cards and guidelines are built from the seed files in place, as the seed runner builds them
// (apps/api/scripts/seed.mjs, apps/api/scripts/lib/tariff-card.mjs): the tariff seed file, the rate-card timeline
// and its delta files, and the guideline file. The golden figures must reconcile "with the seed as it stands"
// (specs/15 CC-13 behaviour 1), so a copy that could drift from the seed is not kept here. The mapping below
// mirrors `tariff-card.mjs` (which calc-core may not import, specs/14 §1 rule 1); it only renames keys and
// expands codes, it never changes a value. Checksums are SHA-256 over CC-03 / CC-04 `canonicalise`, the same
// value the seed runner stores, so `meta.rate_card_checksum` of a test result equals the stored one.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  MissingTariffError,
  RateCardRegistry,
  canonicalise,
  canonicaliseGuideline,
  compareIsoDate,
  parseGuideline,
  parseRateCard,
} from "../../src/index.js";
import type { IsoDate, Meta, RateCard, RegulatoryGuideline, TariffBundle } from "../../src/index.js";

type Row = Record<string, unknown>;

const REPO_ROOT = new URL("../../../../", import.meta.url);

function readJson(relative: string): Row {
  return JSON.parse(readFileSync(fileURLToPath(new URL(relative, REPO_ROOT)), "utf8")) as Row;
}

function rows(value: unknown, where: string): Row[] {
  if (!Array.isArray(value)) throw new Error(`fixtures: ${where} is not an array`);
  return value as Row[];
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// ---- seed extraction format -> RateCard document (tariff-card.mjs SEED_MAP, normaliseRows) ----

const BAND_KINDS: Record<string, string> = {
  age: "age",
  cc: "engine_capacity",
  kw: "power_output",
  gvw: "gross_vehicle_weight",
  seat: "seating_capacity",
};
const POWERTRAINS: Record<string, string> = { "-": "-", ev: "electric", non_ev: "non_electric", bio_fuel: "bio_fuel" };
const PARAMETER_KEYS: Record<string, string> = {
  accessories_pct: "accessories_percent",
  cng_od_pct: "cng_own_damage_percent",
  cng_tp: "cng_third_party",
  gvw_surcharge_above_kg: "gross_vehicle_weight_surcharge_above_kg",
  gvw_surcharge_per_100kg: "gross_vehicle_weight_surcharge_per_100kg",
  imt23_pct: "imt23_percent",
  imt34_pct: "imt34_percent",
  imt44_pct: "imt44_percent",
  imt47_pct: "imt47_percent",
  ll_employees_max: "legal_liability_employees_max",
  ll_per_employee: "legal_liability_per_employee",
  pillion_pa: "pillion_personal_accident",
};
const PARAMETER_PREFIXES: ReadonlyArray<[string, string]> = [
  ["od_passenger_load.", "own_damage_passenger_load."],
  ["pa_per_passenger.", "personal_accident_per_passenger."],
  ["vd.cap.", "voluntary_deductible_cap."],
  ["vd.pct.", "voluntary_deductible_percent."],
];
const LINE_CODES: Record<string, string> = { cng_tp: "cng_third_party", basic_tp: "basic_third_party" };

function mustMap(map: Record<string, string>, value: unknown, what: string): string {
  const mapped = typeof value === "string" ? map[value] : undefined;
  if (mapped === undefined) throw new Error(`fixtures: unknown ${what} ${JSON.stringify(value)}`);
  return mapped;
}

function parameterKey(value: unknown): string {
  const key = String(value);
  const mapped = PARAMETER_KEYS[key];
  if (mapped !== undefined) return mapped;
  for (const [from, to] of PARAMETER_PREFIXES) if (key.startsWith(from)) return to + key.slice(from.length);
  return key;
}

interface Table {
  /** Key of the table in the seed file and in a delta file. */
  readonly seed: string;
  /** Key of the table in the RateCard document. */
  readonly doc: "bands" | "ownDamageRates" | "thirdPartyAmounts" | "parameters" | "taxRules";
  readonly map: (r: Row) => Row;
  /** Primary key of doc 05 §4, over the mapped row. */
  readonly key: (r: Row) => string;
}

const join = (...parts: unknown[]): string => parts.map(String).join("\u0001");

const TABLES: readonly Table[] = [
  {
    seed: "bands",
    doc: "bands",
    map: (r) => ({
      vehicleClass: r["vehicle_class"],
      bandKind: mustMap(BAND_KINDS, r["kind"], "band kind"),
      bandCode: r["code"],
      lower: r["min_value"],
      upper: r["max_value"] ?? null,
    }),
    key: (r) => join(r["vehicleClass"], r["bandKind"], r["bandCode"]),
  },
  {
    seed: "od_rates",
    doc: "ownDamageRates",
    map: (r) => ({
      vehicleClass: r["vehicle_class"],
      zone: r["zone"],
      powertrain: mustMap(POWERTRAINS, r["powertrain"], "powertrain"),
      subclass: r["subclass"],
      ageSlab: r["age_slab"],
      bandCode: r["band"],
      rate: r["rate_pct"],
      isReviewRequired: r["needs_review"],
    }),
    key: (r) => join(r["vehicleClass"], r["zone"], r["powertrain"], r["subclass"], r["ageSlab"], r["bandCode"]),
  },
  {
    seed: "tp_amounts",
    doc: "thirdPartyAmounts",
    map: (r) => ({
      vehicleClass: r["vehicle_class"],
      component: r["component"],
      powertrain: mustMap(POWERTRAINS, r["powertrain"], "powertrain"),
      subclass: r["subclass"],
      bandCode: r["band"],
      tenureYears: r["tenure_years"],
      amount: r["amount"],
      isReviewRequired: r["needs_review"],
    }),
    key: (r) =>
      join(r["vehicleClass"], r["component"], r["powertrain"], r["subclass"], r["bandCode"], r["tenureYears"]),
  },
  {
    seed: "parameters",
    doc: "parameters",
    map: (r) => ({
      vehicleClass: r["vehicle_class"],
      parameterKey: parameterKey(r["key"]),
      value: r["value"],
      unit: r["unit"],
    }),
    key: (r) => join(r["vehicleClass"], r["parameterKey"]),
  },
  {
    seed: "tax_rules",
    doc: "taxRules",
    map: (r) => ({
      vehicleClass: r["vehicle_class"],
      premiumLineCode: LINE_CODES[String(r["line_code"])] ?? r["line_code"],
      taxGroupCode: r["group_code"],
      rate: r["rate_pct"],
    }),
    key: (r) => join(r["vehicleClass"], r["premiumLineCode"]),
  },
];

type Content = Record<Table["doc"], Row[]>;

function contentOf(seed: Row): Content {
  const content = {} as Content;
  for (const t of TABLES) content[t.doc] = rows(seed[t.seed], `seed ${t.seed}`).map(t.map);
  return content;
}

/** A later card: the previous card's content plus a delta file (`set` replaces, `add` adds, `remove` drops). */
function applyDelta(base: Content, delta: Row, where: string): Content {
  const content = {} as Content;
  for (const t of TABLES) content[t.doc] = base[t.doc].map((r) => ({ ...r }));
  for (const op of ["set", "add", "remove"] as const) {
    const tables = (delta[op] ?? {}) as Row;
    for (const [seedTable, list] of Object.entries(tables)) {
      const t = TABLES.find((x) => x.seed === seedTable);
      if (t === undefined) throw new Error(`fixtures: ${where}: ${op}.${seedTable} is not a seed table`);
      for (const raw of rows(list, `${where} ${op}.${seedTable}`)) {
        const row = t.map(raw);
        const at = content[t.doc].findIndex((r) => t.key(r) === t.key(row));
        if (op === "add") {
          if (at >= 0) throw new Error(`fixtures: ${where}: add.${seedTable} row already exists`);
          content[t.doc].push(row);
        } else if (at < 0) {
          throw new Error(`fixtures: ${where}: ${op}.${seedTable} row has no match in the base card`);
        } else if (op === "set") {
          content[t.doc][at] = row;
        } else {
          content[t.doc].splice(at, 1);
        }
      }
    }
  }
  return content;
}

function buildCard(code: string, validFrom: IsoDate, validTo: IsoDate | null, content: Content): RateCard {
  const doc = { rateCardCode: code, validFrom, validTo, checksum: "-", ...content };
  const checksum = sha256(canonicalise(parseRateCard(doc)));
  return parseRateCard({ ...doc, checksum });
}

function loadRateCards(): RateCard[] {
  const seed = readJson("specs/reference/tariff-2022-23-seed.json");
  const timeline = rows(readJson("apps/api/db/seeds/rate-cards.json")["rate_cards"], "rate_cards");
  const cards: RateCard[] = [];
  let content = contentOf(seed);
  timeline.forEach((entry, n) => {
    const code = String(entry["rate_card_code"]);
    const next = timeline[n + 1];
    const validTo = next === undefined ? null : String(next["valid_from"]);
    const delta = entry["delta"];
    if (typeof delta === "string") content = applyDelta(content, readJson(`apps/api/db/seeds/${delta}`), delta);
    cards.push(buildCard(code, String(entry["valid_from"]), validTo, content));
  });
  return cards;
}

// ---- guideline seed -> RegulatoryGuideline document (seed.mjs toGuidelineDocument) ----

function loadGuidelines(): RegulatoryGuideline[] {
  const file = readJson("apps/api/db/seeds/guidelines.json");
  const ruleSets = file["override_rules"] as Record<string, unknown>;
  return rows(file["guidelines"], "guidelines").map((g) => {
    const doc = {
      guidelineCode: g["guideline_code"],
      validFrom: g["valid_from"],
      validTo: g["valid_to"] ?? null,
      checksum: "-",
      overrideRules: rows(ruleSets[String(g["override_rules"])], `override_rules.${String(g["override_rules"])}`).map(
        (r) => ({
          vehicleClass: r["vehicle_class_code"],
          targetKind: r["target_kind"],
          targetKey: r["target_key"],
          mutability: r["mutability"],
          min: r["min_value"],
          max: r["max_value"],
          note: r["rule_note"],
        }),
      ),
      disclosureRules: rows(g["disclosure_rules"], "disclosure_rules").map((d) => ({
        vehicleClass: d["vehicle_class_code"],
        premiumLineCode: d["premium_line_code"],
        sectionCode: d["disclosure_section_code"],
        sectionLabel: d["disclosure_section_label"],
        sortOrder: d["sort_order"],
        isMandatory: d["is_mandatory"],
        isOptionFormRequired: d["is_option_form_required"],
      })),
    };
    const checksum = sha256(canonicaliseGuideline(parseGuideline(doc)));
    return parseGuideline({ ...doc, checksum });
  });
}

// ---- the bundles ----

export const RATE_CARDS: readonly RateCard[] = Object.freeze(loadRateCards());
export const GUIDELINES: readonly RegulatoryGuideline[] = Object.freeze(loadGuidelines());

const registry = new RateCardRegistry();
for (const card of RATE_CARDS) registry.add(card);

function inForce(doc: { validFrom: IsoDate; validTo?: IsoDate }, asOf: IsoDate): boolean {
  return compareIsoDate(doc.validFrom, asOf) <= 0 && (doc.validTo === undefined || compareIsoDate(asOf, doc.validTo) < 0);
}

/** The card of a code (the first card is the one `tariff_missing` is checked against). */
export function rateCard(code: string): RateCard {
  const card = RATE_CARDS.find((c) => c.rateCardCode === code);
  if (card === undefined) throw new Error(`fixtures: no rate card ${code}`);
  return card;
}

/** The guideline of a code. */
export function guideline(code: string): RegulatoryGuideline {
  const found = GUIDELINES.find((g) => g.guidelineCode === code);
  if (found === undefined) throw new Error(`fixtures: no guideline ${code}`);
  return found;
}

/**
 * The bundle `GET /tariff/bundle?on=asOf` would serve with no insurer override: the card and the guideline in
 * force on the date (TAR-04). Throws MissingTariffError when either is missing.
 */
export function bundleOn(asOf: IsoDate): TariffBundle {
  const card = RATE_CARDS.find((c) => inForce(c, asOf));
  const guide = GUIDELINES.find((g) => inForce(g, asOf));
  if (card === undefined) throw new MissingTariffError(`fixtures: no rate card in force on ${asOf}`);
  if (guide === undefined) throw new MissingTariffError(`fixtures: no guideline in force on ${asOf}`);
  return { rateCard: card, guideline: guide };
}

/**
 * The bundle of a stored result, rebuilt from the codes and checksums in its `meta` only (snapshot recompute,
 * specs/15 CC-13 behaviour 4): the card through RateCardRegistry `(code, checksum)`, the guideline by its code and
 * checksum. A code or checksum the fixtures do not hold throws.
 */
export function bundleFromMeta(meta: Pick<Meta, "rate_card" | "rate_card_checksum" | "guideline" | "guideline_checksum" | "insurer_override">): TariffBundle {
  const card = registry.get(meta.rate_card, meta.rate_card_checksum);
  if (card === undefined) throw new Error(`fixtures: no rate card ${meta.rate_card} with checksum ${meta.rate_card_checksum}`);
  const guide = GUIDELINES.find((g) => g.guidelineCode === meta.guideline && g.checksum === meta.guideline_checksum);
  if (guide === undefined) throw new Error(`fixtures: no guideline ${meta.guideline} with checksum ${meta.guideline_checksum}`);
  if (meta.insurer_override !== null) throw new Error("fixtures: the fixtures hold no insurer override card");
  return { rateCard: card, guideline: guide };
}
