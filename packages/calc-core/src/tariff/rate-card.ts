// CC-03 tariff: the immutable in-memory form of one rate card and its parser (specs/15 "## CC-03"; doc 05 §4).
// No rate, amount, bound or parameter value is written here: every number comes from the document.
import { Money, Percent, compareIsoDate, parseIsoDate } from "../domain/index.js";
import type { IsoDate, Powertrain, VehicleClass, Zone } from "../domain/index.js";
import { TariffFormatError } from "./errors.js";

// (confirm) The LLD gives the fields of `RateCard` and `Band` only. The fields of `OwnDamageRate`,
// `ThirdPartyAmount`, `Parameter` and `TaxRule` below follow the columns of doc 05 §4 (migration 0004), named
// as the lookup keys and results of the LLD name them (`zone`, `subclass`, `ageSlab`, `rate`, `amount`, ...).

export interface Band {
  readonly vehicleClass: VehicleClass;
  readonly bandKind: "age" | "engine_capacity" | "power_output" | "gross_vehicle_weight" | "seating_capacity";
  readonly bandCode: string;
  /** Fixed-scale decimal string, 3 dp. Exclusive or inclusive by `bandKind` (see `resolveBand`). */
  readonly lower: string;
  /** Fixed-scale decimal string, 3 dp. Absent = open ended. */
  readonly upper?: string;
}

export interface OwnDamageRate {
  readonly vehicleClass: VehicleClass;
  readonly zone: Zone;
  /** "-" when the tariff does not split the cell by fuel. */
  readonly powertrain: Powertrain;
  /** "-" = not applicable. */
  readonly subclass: string;
  /** "-" = not applicable. */
  readonly ageSlab: string;
  /** "-" = not applicable. */
  readonly bandCode: string;
  readonly rate: Percent;
  readonly isReviewRequired: boolean;
}

export interface ThirdPartyAmount {
  readonly vehicleClass: VehicleClass;
  readonly component: string;
  /** "-" when the tariff does not split the cell by fuel. */
  readonly powertrain: Powertrain;
  /** "-" = not applicable. */
  readonly subclass: string;
  /** "-" = not applicable. */
  readonly bandCode: string;
  readonly tenureYears: number;
  readonly amount: Money;
  readonly isReviewRequired: boolean;
}

export interface Parameter {
  /** A vehicle class, or "*" for all classes. */
  readonly vehicleClass: VehicleClass | "*";
  readonly parameterKey: string;
  /** Fixed-scale decimal string, 3 dp, in the unit named by `unit`; typed on read by `ParamBag`. */
  readonly value: string;
  readonly unit: "rupees" | "percent" | "count" | "kg";
}

/** Exposed as data; the resolution order is CC-07. */
export interface TaxRule {
  /** A vehicle class, or "*" for all classes. */
  readonly vehicleClass: VehicleClass | "*";
  /** A premium line code, or "*" for all lines. */
  readonly premiumLineCode: string;
  readonly taxGroupCode: string;
  readonly rate: Percent;
}

export interface RateCard {
  readonly rateCardCode: string;
  /** The card applies on [validFrom, validTo). */
  readonly validFrom: IsoDate;
  readonly validTo?: IsoDate;
  /** Carried, never computed here. */
  readonly checksum: string;
  readonly bands: readonly Band[];
  readonly ownDamageRates: readonly OwnDamageRate[];
  readonly thirdPartyAmounts: readonly ThirdPartyAmount[];
  readonly parameters: readonly Parameter[];
  readonly taxRules: readonly TaxRule[];
}

// ---- helpers shared inside the unit (not part of the public interface) ----

/** Joins the parts of a primary key of doc 05 §4 into one map key. */
export function joinKey(...parts: ReadonlyArray<string | number>): string {
  return parts.join("\u0001");
}

const DECIMAL_3DP_PATTERN = /^(-?)(\d+)(?:\.(\d{1,3}))?$/;

/** A decimal string with at most 3 dp as a whole number of thousandths; null when it is not one. */
export function toThousandths(value: unknown): bigint | null {
  const match = typeof value === "string" ? DECIMAL_3DP_PATTERN.exec(value) : null;
  if (match === null) return null;
  const magnitude = BigInt((match[2] ?? "") + (match[3] ?? "").padEnd(3, "0"));
  return match[1] === "-" ? -magnitude : magnitude;
}

/** Thousandths as a fixed-scale string with `dp` decimals; the caller makes sure nothing is cut off. */
export function fromThousandths(thousandths: bigint, dp: 2 | 3): string {
  const magnitude = thousandths < 0n ? -thousandths : thousandths;
  const digits = magnitude.toString().padStart(4, "0");
  const whole = digits.slice(0, -3);
  const fraction = digits.slice(-3).slice(0, dp);
  return `${thousandths < 0n ? "-" : ""}${whole}.${fraction}`;
}

// ---- parser ----

type JsonObject = Record<string, unknown>;

// Typed as records over the CC-01 vocabularies so that a value added there fails to compile here.
const VEHICLE_CLASSES: Record<VehicleClass, true> = {
  "two-wheeler": true,
  "two-wheeler-pcv": true,
  "private-car": true,
  "pcv-taxi": true,
  "pcv-three-wheeler": true,
  "pcv-bus": true,
  "gcv-three-wheeler": true,
  "gcv-four-wheeler": true,
  "misc-d": true,
};
const ZONES: Record<Zone, true> = { A: true, B: true, C: true };
const POWERTRAINS: Record<Powertrain, true> = { electric: true, non_electric: true, bio_fuel: true, "-": true };
const BAND_KINDS: Record<Band["bandKind"], true> = {
  age: true,
  engine_capacity: true,
  power_output: true,
  gross_vehicle_weight: true,
  seating_capacity: true,
};
const PARAMETER_UNITS: Record<Parameter["unit"], true> = { rupees: true, percent: true, count: true, kg: true };

function fail(path: string, message: string): never {
  throw new TariffFormatError(`rate card: ${path}: ${message}`);
}

function asObject(value: unknown, path: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(path, "not an object");
  return value as JsonObject;
}

function rows(doc: JsonObject, key: string): JsonObject[] {
  const value = doc[key];
  if (!Array.isArray(value)) fail(key, "not an array");
  return (value as unknown[]).map((row, index) => asObject(row, `${key}[${index}]`));
}

function text(row: JsonObject, key: string, path: string): string {
  const value = row[key];
  if (typeof value !== "string" || value.trim() === "") fail(`${path}.${key}`, "not a non-empty string");
  return value as string;
}

function flag(row: JsonObject, key: string, path: string): boolean {
  const value = row[key];
  if (typeof value !== "boolean") fail(`${path}.${key}`, "not a boolean");
  return value as boolean;
}

function member<T extends string>(row: JsonObject, key: string, path: string, allowed: Record<T, true>): T {
  const value = text(row, key, path);
  if (!Object.prototype.hasOwnProperty.call(allowed, value)) {
    fail(`${path}.${key}`, `not one of ${Object.keys(allowed).join(", ")}: ${JSON.stringify(value)}`);
  }
  return value as T;
}

function classOrAny(row: JsonObject, path: string): VehicleClass | "*" {
  return row["vehicleClass"] === "*" ? "*" : member(row, "vehicleClass", path, VEHICLE_CLASSES);
}

function date(row: JsonObject, key: string, path: string): IsoDate {
  const value = row[key];
  try {
    return parseIsoDate(value as string);
  } catch {
    return fail(`${path}.${key}`, `not a YYYY-MM-DD calendar date: ${JSON.stringify(value)}`);
  }
}

function percent(row: JsonObject, key: string, path: string): Percent {
  const value = row[key];
  try {
    return Percent.of(value as string);
  } catch {
    return fail(`${path}.${key}`, `not a decimal string with at most 3 dp: ${JSON.stringify(value)}`);
  }
}

function money(row: JsonObject, key: string, path: string): Money {
  const value = row[key];
  try {
    return Money.of(value as string);
  } catch {
    return fail(`${path}.${key}`, `not a decimal string with at most 2 dp: ${JSON.stringify(value)}`);
  }
}

/** A decimal string with at most 3 dp, returned at its fixed scale of 3 dp. */
function decimal3(row: JsonObject, key: string, path: string): string {
  const thousandths = toThousandths(row[key]);
  if (thousandths === null) {
    fail(`${path}.${key}`, `not a decimal string with at most 3 dp: ${JSON.stringify(row[key])}`);
  }
  return fromThousandths(thousandths as bigint, 3);
}

function isAbsent(value: unknown): boolean {
  return value === undefined || value === null;
}

/** Refuses a second row with the same primary key (doc 05 §4): the lookups are maps keyed by it. */
function unique(seen: Set<string>, key: string, path: string): void {
  if (seen.has(key)) fail(path, "duplicate primary key");
  seen.add(key);
}

function parseBand(row: JsonObject, path: string): Band {
  const band = {
    vehicleClass: member(row, "vehicleClass", path, VEHICLE_CLASSES),
    bandKind: member(row, "bandKind", path, BAND_KINDS),
    bandCode: text(row, "bandCode", path),
    lower: decimal3(row, "lower", path),
  };
  return Object.freeze(isAbsent(row["upper"]) ? band : { ...band, upper: decimal3(row, "upper", path) });
}

function parseOwnDamageRate(row: JsonObject, path: string): OwnDamageRate {
  return Object.freeze({
    vehicleClass: member(row, "vehicleClass", path, VEHICLE_CLASSES),
    zone: member(row, "zone", path, ZONES),
    powertrain: member(row, "powertrain", path, POWERTRAINS),
    subclass: text(row, "subclass", path),
    ageSlab: text(row, "ageSlab", path),
    bandCode: text(row, "bandCode", path),
    rate: percent(row, "rate", path),
    isReviewRequired: flag(row, "isReviewRequired", path),
  });
}

function parseThirdPartyAmount(row: JsonObject, path: string): ThirdPartyAmount {
  const tenureYears = row["tenureYears"];
  if (typeof tenureYears !== "number" || !Number.isSafeInteger(tenureYears) || tenureYears < 1) {
    fail(`${path}.tenureYears`, "not a whole number of years, 1 or more");
  }
  return Object.freeze({
    vehicleClass: member(row, "vehicleClass", path, VEHICLE_CLASSES),
    component: text(row, "component", path),
    powertrain: member(row, "powertrain", path, POWERTRAINS),
    subclass: text(row, "subclass", path),
    bandCode: text(row, "bandCode", path),
    tenureYears: tenureYears as number,
    amount: money(row, "amount", path),
    isReviewRequired: flag(row, "isReviewRequired", path),
  });
}

function parseParameter(row: JsonObject, path: string): Parameter {
  return Object.freeze({
    vehicleClass: classOrAny(row, path),
    parameterKey: text(row, "parameterKey", path),
    value: decimal3(row, "value", path),
    unit: member(row, "unit", path, PARAMETER_UNITS),
  });
}

function parseTaxRule(row: JsonObject, path: string): TaxRule {
  return Object.freeze({
    vehicleClass: classOrAny(row, path),
    premiumLineCode: text(row, "premiumLineCode", path),
    taxGroupCode: text(row, "taxGroupCode", path),
    rate: percent(row, "rate", path),
  });
}

function parseTable<T>(
  doc: JsonObject,
  table: string,
  parseRow: (row: JsonObject, path: string) => T,
  primaryKey: (row: T) => string,
): readonly T[] {
  const seen = new Set<string>();
  return Object.freeze(
    rows(doc, table).map((row, index) => {
      const path = `${table}[${index}]`;
      const parsed = parseRow(row, path);
      unique(seen, primaryKey(parsed), path);
      return parsed;
    }),
  );
}

/**
 * Validates the shape of a rate-card document, converts every number from its decimal string and returns the
 * card deep-frozen. Throws TariffFormatError on a malformed document.
 *
 * (confirm) The specs do not give the JSON form of the document. It is taken as the `RateCard` interface itself:
 * the same camelCase keys, `rate` and `amount` as decimal strings, `upper` and `validTo` absent or null when open.
 * A JSON text (string) is parsed first; unknown keys are ignored. Only the shape is checked here: value ranges
 * and cross-row rules (0 to 100, contiguous bands, references) are the findings of CC-11.
 * (confirm) `validFrom` and `checksum` are required, as the interface writes them; a draft card (doc 05 §4:
 * no dates and no checksum yet) therefore cannot be parsed until the caller supplies both.
 */
export function parseRateCard(json: unknown): RateCard {
  let source = json;
  if (typeof json === "string") {
    try {
      source = JSON.parse(json);
    } catch {
      fail("document", "not valid JSON");
    }
  }
  const doc = asObject(source, "document");

  const validFrom = date(doc, "validFrom", "document");
  const header = {
    rateCardCode: text(doc, "rateCardCode", "document"),
    validFrom,
    checksum: text(doc, "checksum", "document"),
  };
  let validTo: IsoDate | undefined;
  if (!isAbsent(doc["validTo"])) {
    validTo = date(doc, "validTo", "document");
    if (compareIsoDate(validFrom, validTo) >= 0) fail("document.validTo", "not after validFrom");
  }

  const content = {
    bands: parseTable(doc, "bands", parseBand, (r) => joinKey(r.vehicleClass, r.bandKind, r.bandCode)),
    ownDamageRates: parseTable(doc, "ownDamageRates", parseOwnDamageRate, (r) =>
      joinKey(r.vehicleClass, r.zone, r.powertrain, r.subclass, r.ageSlab, r.bandCode),
    ),
    thirdPartyAmounts: parseTable(doc, "thirdPartyAmounts", parseThirdPartyAmount, (r) =>
      joinKey(r.vehicleClass, r.component, r.powertrain, r.subclass, r.bandCode, r.tenureYears),
    ),
    parameters: parseTable(doc, "parameters", parseParameter, (r) => joinKey(r.vehicleClass, r.parameterKey)),
    taxRules: parseTable(doc, "taxRules", parseTaxRule, (r) => joinKey(r.vehicleClass, r.premiumLineCode)),
  };

  return Object.freeze(validTo === undefined ? { ...header, ...content } : { ...header, validTo, ...content });
}
