// CC-04 guideline: the per-insurer override card and its parser (specs/15 "## CC-04"; doc 03 §7A; doc 05 §4
// tariff.insurer_override_cards, insurer_own_damage_overrides, insurer_parameter_overrides).
import { Percent } from "../domain/index.js";
import type { IsoDate, Powertrain, VehicleClass, Zone } from "../domain/index.js";
import type { Parameter } from "../tariff/index.js";
import { DocumentReader, POWERTRAINS, VEHICLE_CLASSES, ZONES_OR_ANY, joinKey } from "./parse-util.js";
import type { JsonObject } from "./parse-util.js";

/** One insurer OD row. A dimension of "-" is a wildcard that matches any value of the cell. */
export interface InsurerOwnDamageOverride {
  readonly vehicleClass: VehicleClass;
  readonly zone: Zone | "-";
  readonly powertrain: Powertrain;
  readonly subclass: string;
  readonly ageSlab: string;
  readonly bandCode: string;
  /** `rate_percent` replaces the base rate; `discount_percent` reduces it. */
  readonly mode: "rate_percent" | "discount_percent";
  readonly value: Percent;
}

export interface InsurerOverrideCard {
  readonly overrideCode: string;
  readonly insurerId: string;
  /**
   * The guideline the card was validated against.
   * (confirm) The stored card references `guideline_id`; in memory the guideline is named by its code.
   */
  readonly guidelineCode: string;
  /** The card applies on [validFrom, validTo). */
  readonly validFrom: IsoDate;
  readonly validTo?: IsoDate;
  /** Carried, never computed here. */
  readonly checksum: string;
  readonly ownDamageOverrides: readonly InsurerOwnDamageOverride[];
  /** Same shape as the card's parameters, so CC-03 `buildParamBag` lays them over the base. */
  readonly parameterOverrides: readonly Parameter[];
}

/** The cell a rate is looked up for (the key of CC-03 `lookupOwnDamageRate`). */
export interface OdCellKey {
  readonly cls: VehicleClass;
  readonly zone: Zone;
  readonly powertrain: Powertrain;
  readonly subclass: string;
  readonly ageSlab: string;
  readonly band: string;
}

const MODES: Record<InsurerOwnDamageOverride["mode"], true> = { rate_percent: true, discount_percent: true };
const UNITS: Record<Parameter["unit"], true> = { rupees: true, percent: true, count: true, kg: true };

const reader = new DocumentReader("insurer override card");

function percent(row: JsonObject, key: string, path: string): Percent {
  try {
    return Percent.of(row[key] as string);
  } catch {
    return reader.fail(`${path}.${key}`, `not a decimal string with at most 3 dp: ${JSON.stringify(row[key])}`);
  }
}

function parseOwnDamageOverride(row: JsonObject, path: string): InsurerOwnDamageOverride {
  return {
    vehicleClass: reader.member(row, "vehicleClass", path, VEHICLE_CLASSES),
    zone: reader.member(row, "zone", path, ZONES_OR_ANY),
    powertrain: reader.member(row, "powertrain", path, POWERTRAINS),
    subclass: reader.text(row, "subclass", path),
    ageSlab: reader.text(row, "ageSlab", path),
    bandCode: reader.text(row, "bandCode", path),
    mode: reader.member(row, "mode", path, MODES),
    value: percent(row, "value", path),
  };
}

function parseParameterOverride(row: JsonObject, path: string): Parameter {
  return {
    vehicleClass: reader.classOrAny(row, path),
    parameterKey: reader.text(row, "parameterKey", path),
    value: reader.decimal3(row, "value", path),
    unit: reader.member(row, "unit", path, UNITS),
  };
}

/**
 * Validates the shape of an insurer override card and returns it deep-frozen. Throws TariffFormatError on a
 * malformed document. Guideline checks are `checkOverrideCard` (runtime) and CC-11 (publication).
 * (confirm) JSON form = the interface itself, as for the rate card and the guideline.
 */
export function parseInsurerOverride(json: unknown): InsurerOverrideCard {
  const doc = reader.root(json);
  const header = {
    overrideCode: reader.text(doc, "overrideCode", "document"),
    insurerId: reader.text(doc, "insurerId", "document"),
    guidelineCode: reader.text(doc, "guidelineCode", "document"),
    ...reader.validity(doc),
    checksum: reader.text(doc, "checksum", "document"),
  };
  return Object.freeze({
    ...header,
    ownDamageOverrides: reader.table(doc, "ownDamageOverrides", parseOwnDamageOverride, (r) =>
      joinKey(r.vehicleClass, r.zone, r.powertrain, r.subclass, r.ageSlab, r.bandCode),
    ),
    parameterOverrides: reader.table(doc, "parameterOverrides", parseParameterOverride, (r) =>
      joinKey(r.vehicleClass, r.parameterKey),
    ),
  });
}
