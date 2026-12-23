// TAR-01 rate-cards, the import mapping (specs/17 "## TAR-01" behaviour 3): rows of a CSV or
// XLSX file (read by AP-17 as strings) → the five content tables. Extraction-format keys and
// abbreviated codes are expanded to the stored values the way the seed runner does it
// (apps/api/scripts/lib/tariff-card.mjs, doc 09); a value is never changed. Amounts stay decimal
// strings end to end: a non-numeric cell is a row error and nothing is written.
//
// File layout (confirm: the specs name the sheets, AP-17 reads the first sheet only): one sheet,
// one row per content row, a `table` column naming the content table — the seed name (`bands`,
// `od_rates`, `tp_amounts`, `parameters`, `tax_rules`) or the database name — and the columns of
// that table under their seed keys (`vehicle_class`, `zone`, `rate_pct`, …) or database names
// (`vehicle_class_code`, `registration_zone`, `rate_percent`, …). Cells of other tables' columns
// are left empty.
import type { TabularRow } from "../../platform/tabular/index.js";
import type { BandRow, CardContent, ContentTable, OwnDamageRow, ParameterRow, TaxRuleRow, ThirdPartyRow } from "./repository.js";

/** seed / database table name → content table. */
const TABLES: Readonly<Record<string, ContentTable>> = {
  bands: "bands",
  od_rates: "own_damage_rates",
  own_damage_rates: "own_damage_rates",
  tp_amounts: "third_party_amounts",
  third_party_amounts: "third_party_amounts",
  parameters: "parameters",
  tax_rules: "tax_rules",
};

/** content table → database column → seed key (tariff-card.mjs SEED_MAP). */
const SEED_KEYS: Readonly<Record<ContentTable, Readonly<Record<string, string>>>> = {
  bands: { vehicle_class_code: "vehicle_class", band_kind: "kind", band_code: "code", lower_bound: "min_value", upper_bound: "max_value" },
  own_damage_rates: {
    vehicle_class_code: "vehicle_class",
    registration_zone: "zone",
    powertrain: "powertrain",
    tariff_subclass: "subclass",
    vehicle_age_slab: "age_slab",
    band_code: "band",
    rate_percent: "rate_pct",
    is_review_required: "needs_review",
  },
  third_party_amounts: {
    vehicle_class_code: "vehicle_class",
    premium_component: "component",
    powertrain: "powertrain",
    tariff_subclass: "subclass",
    band_code: "band",
    tenure_years: "tenure_years",
    component_amount: "amount",
    is_review_required: "needs_review",
  },
  parameters: { vehicle_class_code: "vehicle_class", parameter_key: "key", parameter_value: "value", value_unit: "unit" },
  tax_rules: { vehicle_class_code: "vehicle_class", premium_line_code: "line_code", tax_group_code: "group_code", rate_percent: "rate_pct" },
};

// Abbreviated seed codes → stored codes; codes not listed are stored unchanged (tariff-card.mjs).
const BAND_KINDS: Readonly<Record<string, string>> = {
  age: "age",
  cc: "engine_capacity",
  kw: "power_output",
  gvw: "gross_vehicle_weight",
  seat: "seating_capacity",
  engine_capacity: "engine_capacity",
  power_output: "power_output",
  gross_vehicle_weight: "gross_vehicle_weight",
  seating_capacity: "seating_capacity",
};
const POWERTRAINS: Readonly<Record<string, string>> = {
  "-": "-",
  ev: "electric",
  non_ev: "non_electric",
  bio_fuel: "bio_fuel",
  electric: "electric",
  non_electric: "non_electric",
};
const PARAMETER_KEYS: Readonly<Record<string, string>> = {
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
const PARAMETER_PREFIXES: readonly (readonly [string, string])[] = [
  ["od_passenger_load.", "own_damage_passenger_load."],
  ["pa_per_passenger.", "personal_accident_per_passenger."],
  ["vd.cap.", "voluntary_deductible_cap."],
  ["vd.pct.", "voluntary_deductible_percent."],
];
const LINE_CODES: Readonly<Record<string, string>> = { cng_tp: "cng_third_party", basic_tp: "basic_third_party" };
const VALUE_UNITS: ReadonlySet<string> = new Set(["rupees", "percent", "count", "kg"]);

const DECIMAL = /^-?\d+(?:\.\d+)?$/;
const CODE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Row errors by `row <n>` (1-based file row), as `validation_failed.errors`. */
export type ImportErrors = Record<string, string[]>;

export type ImportResult = { ok: true; content: CardContent; rows: number } | { ok: false; errors: ImportErrors };

class RowReader {
  readonly errors: string[] = [];

  constructor(
    private readonly cells: Record<string, string>,
    private readonly table: ContentTable,
  ) {}

  /** The cell of a database column, under its database name or its seed key. */
  raw(column: string): string {
    const direct = this.cells[column];
    if (direct !== undefined && direct.trim() !== "") return direct.trim();
    const seedKey = SEED_KEYS[this.table][column];
    const seeded = seedKey === undefined ? undefined : this.cells[seedKey];
    return seeded === undefined ? "" : seeded.trim();
  }

  text(column: string, fallback?: string): string {
    const value = this.raw(column);
    if (value !== "") return value;
    if (fallback !== undefined) return fallback;
    this.errors.push(`${column}: is required`);
    return "";
  }

  /** A decimal string with at most `scale` decimals, kept as written (no float). */
  decimal(column: string, scale: number, optional = false): string | null {
    const value = this.raw(column);
    if (value === "") {
      if (!optional) this.errors.push(`${column}: is required`);
      return null;
    }
    if (!DECIMAL.test(value)) {
      this.errors.push(`${column}: not a number: ${JSON.stringify(value)}`);
      return null;
    }
    const fraction = value.split(".")[1] ?? "";
    if (fraction.replace(/0+$/, "").length > scale) {
      this.errors.push(`${column}: more than ${scale} decimals`);
      return null;
    }
    return value;
  }

  integer(column: string, fallback: number): number {
    const value = this.raw(column);
    if (value === "") return fallback;
    if (!/^\d{1,4}$/.test(value)) {
      this.errors.push(`${column}: not a whole number`);
      return fallback;
    }
    return Number(value);
  }

  flag(column: string): boolean {
    const value = this.raw(column).toLowerCase();
    if (value === "" || value === "false" || value === "0" || value === "no") return false;
    if (value === "true" || value === "1" || value === "yes") return true;
    this.errors.push(`${column}: not true or false`);
    return false;
  }

  mapped(column: string, map: Readonly<Record<string, string>>, what: string, fallback?: string): string {
    const value = this.text(column, fallback);
    if (value === "") return value;
    const stored = Object.hasOwn(map, value) ? map[value] : undefined;
    if (stored === undefined) {
      this.errors.push(`${column}: unknown ${what} ${JSON.stringify(value)}`);
      return value;
    }
    return stored;
  }

  vehicleClass(classes: ReadonlySet<string>, allowAny: boolean): string {
    const value = this.text("vehicle_class_code");
    if (value === "" || (allowAny && value === "*")) return value;
    if (!CODE.test(value) || !classes.has(value)) this.errors.push(`vehicle_class_code: unknown vehicle class ${JSON.stringify(value)}`);
    return value;
  }
}

function parameterKey(value: string): string {
  const mapped = Object.hasOwn(PARAMETER_KEYS, value) ? PARAMETER_KEYS[value] : undefined;
  if (mapped !== undefined) return mapped;
  for (const [from, to] of PARAMETER_PREFIXES) if (value.startsWith(from)) return to + value.slice(from.length);
  return value;
}

/**
 * Maps the rows of an import file to the content of a card. Every row is checked; with any
 * error the result carries all row errors and no content. `vehicleClasses` are the nine codes.
 */
export function mapImportRows(rows: readonly TabularRow[], vehicleClasses: ReadonlySet<string>): ImportResult {
  const content: CardContent = { bands: [], own_damage_rates: [], third_party_amounts: [], parameters: [], tax_rules: [] };
  const errors: ImportErrors = {};
  if (rows.length === 0) return { ok: false, errors: { file: ["The file has no data rows"] } };

  for (const { rowNumber, cells } of rows) {
    const tableName = (cells["table"] ?? "").trim();
    const table = Object.hasOwn(TABLES, tableName) ? TABLES[tableName] : undefined;
    if (table === undefined) {
      errors[`row ${rowNumber}`] = [`table: expected one of ${Object.keys(TABLES).join(", ")}`];
      continue;
    }
    const r = new RowReader(cells, table);
    switch (table) {
      case "bands": {
        const row: BandRow = {
          vehicle_class_code: r.vehicleClass(vehicleClasses, false),
          band_kind: r.mapped("band_kind", BAND_KINDS, "band kind"),
          band_code: r.text("band_code"),
          lower_bound: r.decimal("lower_bound", 3) ?? "0",
          upper_bound: r.decimal("upper_bound", 3, true),
        };
        content.bands.push(row);
        break;
      }
      case "own_damage_rates": {
        const row: OwnDamageRow = {
          vehicle_class_code: r.vehicleClass(vehicleClasses, false),
          registration_zone: r.text("registration_zone"),
          powertrain: r.mapped("powertrain", POWERTRAINS, "powertrain", "-"),
          tariff_subclass: r.text("tariff_subclass", "-"),
          vehicle_age_slab: r.text("vehicle_age_slab", "-"),
          band_code: r.text("band_code", "-"),
          rate_percent: r.decimal("rate_percent", 3) ?? "0",
          is_review_required: r.flag("is_review_required"),
        };
        content.own_damage_rates.push(row);
        break;
      }
      case "third_party_amounts": {
        const row: ThirdPartyRow = {
          vehicle_class_code: r.vehicleClass(vehicleClasses, false),
          premium_component: r.text("premium_component"),
          powertrain: r.mapped("powertrain", POWERTRAINS, "powertrain", "-"),
          tariff_subclass: r.text("tariff_subclass", "-"),
          band_code: r.text("band_code", "-"),
          tenure_years: r.integer("tenure_years", 1),
          component_amount: r.decimal("component_amount", 2) ?? "0",
          is_review_required: r.flag("is_review_required"),
        };
        content.third_party_amounts.push(row);
        break;
      }
      case "parameters": {
        const unit = r.text("value_unit");
        if (unit !== "" && !VALUE_UNITS.has(unit)) r.errors.push(`value_unit: expected one of ${[...VALUE_UNITS].join(", ")}`);
        const row: ParameterRow = {
          vehicle_class_code: r.vehicleClass(vehicleClasses, true),
          parameter_key: parameterKey(r.text("parameter_key")),
          parameter_value: r.decimal("parameter_value", 3) ?? "0",
          value_unit: unit,
        };
        content.parameters.push(row);
        break;
      }
      case "tax_rules": {
        const line = r.text("premium_line_code");
        const row: TaxRuleRow = {
          vehicle_class_code: r.vehicleClass(vehicleClasses, true),
          premium_line_code: Object.hasOwn(LINE_CODES, line) ? (LINE_CODES[line] ?? line) : line,
          tax_group_code: r.text("tax_group_code"),
          rate_percent: r.decimal("rate_percent", 3) ?? "0",
        };
        content.tax_rules.push(row);
        break;
      }
    }
    if (r.errors.length > 0) errors[`row ${rowNumber}`] = r.errors;
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, content, rows: rows.length };
}
