// Shared by seed.mjs and check-tariff.mjs (AP-04): seed-JSON mapping, delta files, DB read-back, and the bridge to
// calc-core (CC-03 parseRateCard / canonicalise for the checksum, CC-11 validateRateCard for the structural checks).
//
// The tariff seed file (specs/reference/tariff-2022-23-seed.json) keeps the key names of the extraction
// format (od_rates, rate_pct, kind, ...). This module maps them to the database names and expands the
// abbreviated codes (band kinds, powertrains, parameter keys, premium line codes) to the stored values.
// It never changes a value.
import { createHash } from 'node:crypto';

const key = (...p) => p.join('\u0001');

// database table -> columns in table order
export const COLS = {
  bands: ['vehicle_class_code', 'band_kind', 'band_code', 'lower_bound', 'upper_bound'],
  own_damage_rates: ['vehicle_class_code', 'registration_zone', 'powertrain', 'tariff_subclass', 'vehicle_age_slab', 'band_code', 'rate_percent', 'is_review_required'],
  third_party_amounts: ['vehicle_class_code', 'premium_component', 'powertrain', 'tariff_subclass', 'band_code', 'tenure_years', 'component_amount', 'is_review_required'],
  parameters: ['vehicle_class_code', 'parameter_key', 'parameter_value', 'value_unit'],
  tax_rules: ['vehicle_class_code', 'premium_line_code', 'tax_group_code', 'rate_percent'],
};

// database table -> { seed table, database column -> seed key }
export const SEED_MAP = {
  bands: { from: 'bands', cols: { vehicle_class_code: 'vehicle_class', band_kind: 'kind', band_code: 'code', lower_bound: 'min_value', upper_bound: 'max_value' } },
  own_damage_rates: { from: 'od_rates', cols: { vehicle_class_code: 'vehicle_class', registration_zone: 'zone', powertrain: 'powertrain', tariff_subclass: 'subclass', vehicle_age_slab: 'age_slab', band_code: 'band', rate_percent: 'rate_pct', is_review_required: 'needs_review' } },
  third_party_amounts: { from: 'tp_amounts', cols: { vehicle_class_code: 'vehicle_class', premium_component: 'component', powertrain: 'powertrain', tariff_subclass: 'subclass', band_code: 'band', tenure_years: 'tenure_years', component_amount: 'amount', is_review_required: 'needs_review' } },
  parameters: { from: 'parameters', cols: { vehicle_class_code: 'vehicle_class', parameter_key: 'key', parameter_value: 'value', value_unit: 'unit' } },
  tax_rules: { from: 'tax_rules', cols: { vehicle_class_code: 'vehicle_class', premium_line_code: 'line_code', tax_group_code: 'group_code', rate_percent: 'rate_pct' } },
};
const TABLE_OF_SEED = Object.fromEntries(Object.entries(SEED_MAP).map(([t, { from }]) => [from, t]));

// seed code -> stored code (abbreviations expanded; codes not listed are stored unchanged)
const BAND_KINDS = { age: 'age', cc: 'engine_capacity', kw: 'power_output', gvw: 'gross_vehicle_weight', seat: 'seating_capacity' };
const POWERTRAINS = { '-': '-', ev: 'electric', non_ev: 'non_electric', bio_fuel: 'bio_fuel' };
const PARAMETER_KEYS = {
  accessories_pct: 'accessories_percent',
  cng_od_pct: 'cng_own_damage_percent',
  cng_tp: 'cng_third_party',
  gvw_surcharge_above_kg: 'gross_vehicle_weight_surcharge_above_kg',
  gvw_surcharge_per_100kg: 'gross_vehicle_weight_surcharge_per_100kg',
  imt23_pct: 'imt23_percent',
  imt34_pct: 'imt34_percent',
  imt44_pct: 'imt44_percent',
  imt47_pct: 'imt47_percent',
  ll_employees_max: 'legal_liability_employees_max',
  ll_per_employee: 'legal_liability_per_employee',
  pillion_pa: 'pillion_personal_accident',
};
const PARAMETER_PREFIXES = {
  'od_passenger_load.': 'own_damage_passenger_load.',
  'pa_per_passenger.': 'personal_accident_per_passenger.',
  'vd.cap.': 'voluntary_deductible_cap.',
  'vd.pct.': 'voluntary_deductible_percent.',
};
const LINE_CODES = { cng_tp: 'cng_third_party', basic_tp: 'basic_third_party' };

function mapValue(col, value) {
  if (value === null || value === undefined) return value ?? null;
  if (col === 'band_kind') return mustMap(BAND_KINDS, value, 'band kind');
  if (col === 'powertrain') return mustMap(POWERTRAINS, value, 'powertrain');
  if (col === 'premium_line_code') return LINE_CODES[value] ?? value;
  if (col === 'parameter_key') {
    if (PARAMETER_KEYS[value]) return PARAMETER_KEYS[value];
    for (const [from, to] of Object.entries(PARAMETER_PREFIXES)) if (value.startsWith(from)) return to + value.slice(from.length);
    return value;
  }
  return value;
}
function mustMap(map, value, what) {
  if (!(value in map)) throw new Error(`seed: unknown ${what} "${value}"`);
  return map[value];
}

// primary keys of doc 05 §4 (without rate_card_id), database names
export const PK = {
  bands: (r) => key(r.vehicle_class_code, r.band_kind, r.band_code),
  own_damage_rates: (r) => key(r.vehicle_class_code, r.registration_zone, r.powertrain, r.tariff_subclass, r.vehicle_age_slab, r.band_code),
  third_party_amounts: (r) => key(r.vehicle_class_code, r.premium_component, r.powertrain, r.tariff_subclass, r.band_code, r.tenure_years),
  parameters: (r) => key(r.vehicle_class_code, r.parameter_key),
  tax_rules: (r) => key(r.vehicle_class_code, r.premium_line_code),
};

/** Rows of one seed table (extraction format) -> rows as stored (database names, expanded codes, values unchanged). */
export function normaliseRows(table, rows) {
  const { cols } = SEED_MAP[table];
  return rows.map((row) => Object.fromEntries(COLS[table].map((c) => [c, mapValue(c, row[cols[c]])])));
}

/** The whole seed JSON -> { table: rows } in database form. */
export function normaliseSeed(seed) {
  const content = {};
  for (const [table, { from }] of Object.entries(SEED_MAP)) {
    if (!Array.isArray(seed[from])) throw new Error(`seed: "${from}" is not an array`);
    content[table] = normaliseRows(table, seed[from]);
  }
  return content;
}

/**
 * The content of a later card: `base` content plus a delta file (AP-04 LLD, doc 09 §2). The delta names rows in the
 * extraction format under `set` (replace a row with the same primary key; the key must exist), `add` (a new key) and
 * `remove` (rows given by their key columns). Anything else is refused, so a mistyped key cannot slip through.
 */
export function applyDelta(base, delta, where) {
  const content = Object.fromEntries(Object.entries(base).map(([t, rows]) => [t, rows.map((r) => ({ ...r }))]));
  let changed = 0;
  for (const op of ['set', 'add', 'remove']) {
    for (const [seedTable, rows] of Object.entries(delta[op] ?? {})) {
      const table = TABLE_OF_SEED[seedTable];
      if (!table) throw new Error(`${where}: ${op}.${seedTable} is not a seed table (${Object.keys(TABLE_OF_SEED).join(', ')})`);
      if (!Array.isArray(rows)) throw new Error(`${where}: ${op}.${seedTable} is not an array`);
      const index = new Map(content[table].map((r, i) => [PK[table](r), i]));
      for (const [n, raw] of rows.entries()) {
        const row = normaliseRows(table, [raw])[0];
        const k = PK[table](row);
        const at = index.get(k);
        if (op === 'add') {
          if (at !== undefined) throw new Error(`${where}: add.${seedTable}[${n}] already exists in the base card`);
          content[table].push(row);
          index.set(k, content[table].length - 1);
        } else if (at === undefined) {
          throw new Error(`${where}: ${op}.${seedTable}[${n}] has no row with that key in the base card`);
        } else if (op === 'set') {
          content[table][at] = row;
        } else {
          content[table][at] = null;
          index.delete(k);
        }
        changed++;
      }
      content[table] = content[table].filter((r) => r !== null);
    }
  }
  for (const k of Object.keys(delta)) {
    if (!['set', 'add', 'remove', 'rate_card_code', 'base', 'source_reference', '_note'].includes(k)) throw new Error(`${where}: unknown key "${k}"`);
  }
  if (changed === 0) throw new Error(`${where}: the delta changes nothing`);
  return content;
}

/** Database-form content -> the JSON form CC-03 `parseRateCard` reads (the `RateCard` interface, camelCase). */
export function toRateCardDocument({ rateCardCode, validFrom, validTo, checksum }, content) {
  return {
    rateCardCode,
    validFrom,
    validTo: validTo ?? null,
    // (confirm) parseRateCard requires a checksum; the canonical form does not include it, so a placeholder is
    // passed while the checksum is being computed.
    checksum: checksum ?? '-',
    bands: content.bands.map((r) => ({ vehicleClass: r.vehicle_class_code, bandKind: r.band_kind, bandCode: r.band_code, lower: r.lower_bound, upper: r.upper_bound })),
    ownDamageRates: content.own_damage_rates.map((r) => ({
      vehicleClass: r.vehicle_class_code, zone: r.registration_zone, powertrain: r.powertrain, subclass: r.tariff_subclass,
      ageSlab: r.vehicle_age_slab, bandCode: r.band_code, rate: r.rate_percent, isReviewRequired: r.is_review_required,
    })),
    thirdPartyAmounts: content.third_party_amounts.map((r) => ({
      vehicleClass: r.vehicle_class_code, component: r.premium_component, powertrain: r.powertrain, subclass: r.tariff_subclass,
      bandCode: r.band_code, tenureYears: r.tenure_years, amount: r.component_amount, isReviewRequired: r.is_review_required,
    })),
    parameters: content.parameters.map((r) => ({ vehicleClass: r.vehicle_class_code, parameterKey: r.parameter_key, value: r.parameter_value, unit: r.value_unit })),
    taxRules: content.tax_rules.map((r) => ({ vehicleClass: r.vehicle_class_code, premiumLineCode: r.premium_line_code, taxGroupCode: r.tax_group_code, rate: r.rate_percent })),
  };
}

/** SHA-256 (hex) over CC-03 `canonicalise(card)`: code and content, no dates, no checksum. */
export function cardChecksum(core, card) {
  return createHash('sha256').update(core.canonicalise(card), 'utf8').digest('hex');
}

/** Parse (CC-03) and hash database-form content. Throws TariffFormatError on a malformed row. */
export function parseCard(core, header, content) {
  const card = core.parseRateCard(toRateCardDocument(header, content));
  return { card, checksum: cardChecksum(core, card) };
}

export async function readCard(client, rateCardId) {
  const content = {};
  for (const t of Object.keys(COLS)) {
    const { rows } = await client.query(`select ${COLS[t].join(', ')} from tariff.${t} where rate_card_id = $1`, [rateCardId]);
    content[t] = rows;
  }
  return content;
}

/** `[2022-06-01,2024-01-05)` -> { validFrom, validTo } (validTo null when open ended). */
export function parseRange(text) {
  const m = /^\[(\d{4}-\d{2}-\d{2}),(\d{4}-\d{2}-\d{2})?\)$/.exec(text ?? '');
  if (!m) throw new Error(`unexpected valid_during ${text}`);
  return { validFrom: m[1], validTo: m[2] ?? null };
}
export const toRange = (validFrom, validTo) => `[${validFrom},${validTo ?? ''})`;
