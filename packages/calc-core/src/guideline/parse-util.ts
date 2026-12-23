// CC-04 guideline: shape checks shared by the guideline and override-card parsers (internal).
import { compareIsoDate, parseIsoDate } from "../domain/index.js";
import type { IsoDate, Powertrain, VehicleClass, Zone } from "../domain/index.js";
import { TariffFormatError } from "../tariff/index.js";
import { fromThousandths, toThousandths } from "./decimal.js";

export type JsonObject = Record<string, unknown>;

// Typed as records over the CC-01 vocabularies so that a value added there fails to compile here.
export const VEHICLE_CLASSES: Record<VehicleClass, true> = {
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
export const ZONES_OR_ANY: Record<Zone | "-", true> = { A: true, B: true, C: true, "-": true };
export const POWERTRAINS: Record<Powertrain, true> = { electric: true, non_electric: true, bio_fuel: true, "-": true };

export class DocumentReader {
  constructor(readonly what: string) {}

  fail(path: string, message: string): never {
    throw new TariffFormatError(`${this.what}: ${path}: ${message}`);
  }

  /** Parses a JSON text first when given a string. */
  root(json: unknown): JsonObject {
    let source = json;
    if (typeof json === "string") {
      try {
        source = JSON.parse(json);
      } catch {
        this.fail("document", "not valid JSON");
      }
    }
    return this.object(source, "document");
  }

  object(value: unknown, path: string): JsonObject {
    if (typeof value !== "object" || value === null || Array.isArray(value)) this.fail(path, "not an object");
    return value as JsonObject;
  }

  rows(doc: JsonObject, key: string): JsonObject[] {
    const value = doc[key];
    if (!Array.isArray(value)) this.fail(key, "not an array");
    return (value as unknown[]).map((row, index) => this.object(row, `${key}[${index}]`));
  }

  text(row: JsonObject, key: string, path: string): string {
    const value = row[key];
    if (typeof value !== "string" || value.trim() === "") this.fail(`${path}.${key}`, "not a non-empty string");
    return value as string;
  }

  optionalText(row: JsonObject, key: string, path: string): string | undefined {
    return isAbsent(row[key]) ? undefined : this.text(row, key, path);
  }

  flag(row: JsonObject, key: string, path: string): boolean {
    const value = row[key];
    if (typeof value !== "boolean") this.fail(`${path}.${key}`, "not a boolean");
    return value as boolean;
  }

  integer(row: JsonObject, key: string, path: string, min: number): number {
    const value = row[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) {
      this.fail(`${path}.${key}`, `not a whole number of ${min} or more`);
    }
    return value as number;
  }

  member<T extends string>(row: JsonObject, key: string, path: string, allowed: Record<T, true>): T {
    const value = this.text(row, key, path);
    if (!Object.prototype.hasOwnProperty.call(allowed, value)) {
      this.fail(`${path}.${key}`, `not one of ${Object.keys(allowed).join(", ")}: ${JSON.stringify(value)}`);
    }
    return value as T;
  }

  classOrAny(row: JsonObject, path: string): VehicleClass | "*" {
    return row["vehicleClass"] === "*" ? "*" : this.member(row, "vehicleClass", path, VEHICLE_CLASSES);
  }

  /** A decimal string with at most 3 dp, returned at its fixed scale of 3 dp. */
  decimal3(row: JsonObject, key: string, path: string): string {
    const thousandths = toThousandths(row[key]);
    if (thousandths === null) {
      this.fail(`${path}.${key}`, `not a decimal string with at most 3 dp: ${JSON.stringify(row[key])}`);
    }
    return fromThousandths(thousandths as bigint);
  }

  optionalDecimal3(row: JsonObject, key: string, path: string): string | undefined {
    return isAbsent(row[key]) ? undefined : this.decimal3(row, key, path);
  }

  /** `validFrom` (required) and `validTo` (absent or null = open ended), `validFrom < validTo`. */
  validity(doc: JsonObject): { validFrom: IsoDate; validTo?: IsoDate } {
    const validFrom = this.date(doc, "validFrom");
    if (isAbsent(doc["validTo"])) return { validFrom };
    const validTo = this.date(doc, "validTo");
    if (compareIsoDate(validFrom, validTo) >= 0) this.fail("document.validTo", "not after validFrom");
    return { validFrom, validTo };
  }

  private date(doc: JsonObject, key: string): IsoDate {
    const value = doc[key];
    try {
      return parseIsoDate(value as string);
    } catch {
      return this.fail(`document.${key}`, `not a YYYY-MM-DD calendar date: ${JSON.stringify(value)}`);
    }
  }

  /** Parses every row of a table and refuses a second row with the same primary key. */
  table<T>(doc: JsonObject, table: string, parseRow: (row: JsonObject, path: string) => T, key: (row: T) => string): readonly T[] {
    const seen = new Set<string>();
    return Object.freeze(
      this.rows(doc, table).map((row, index) => {
        const path = `${table}[${index}]`;
        const parsed = Object.freeze(parseRow(row, path));
        const primaryKey = key(parsed);
        if (seen.has(primaryKey)) this.fail(path, "duplicate primary key");
        seen.add(primaryKey);
        return parsed;
      }),
    );
  }
}

export function isAbsent(value: unknown): boolean {
  return value === undefined || value === null;
}

/** Joins the parts of a primary key into one map key. */
export function joinKey(...parts: ReadonlyArray<string | number>): string {
  return parts.join("\u0001");
}
