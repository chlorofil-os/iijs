// WEB-05 quoting: the `vehicle` card's data (doc 13 §5): a client's vehicle, whose answers a new
// quote or comparison under it starts from. Pure.
import type { Fuel, QuoteInputs, VehicleAge, VehicleClass, Zone } from "@calc-v2/calc-core";
import { DEFAULT_CLASS, isRecord, isVehicleClass, type QuoteData } from "../quote";

export const VEHICLE_TYPE = "vehicle";

export interface VehicleData {
  readonly vehicleClass: VehicleClass;
  readonly fuel?: Fuel;
  /** Upper case, no spaces (quote-flow-rules §3). */
  readonly regNo?: string;
  readonly ageCode?: VehicleAge;
  /** Engine capacity band (non-EV) or motor power band (EV), 1-based. */
  readonly band?: number;
  readonly zone?: Zone;
  readonly subclass?: string;
}

export const FUELS: readonly Fuel[] = ["non-ev", "ev", "bio-fuel"];
export const ZONES: readonly Zone[] = ["A", "B", "C"];
export const AGES: readonly VehicleAge[] = ["new", 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, "over10"];

export const REG_NO = /^(?:[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}|\d{2}BH\d{4}[A-Z]{1,2})$/;

export const isFuel = (v: unknown): v is Fuel => typeof v === "string" && (FUELS as readonly string[]).includes(v);
export const isZone = (v: unknown): v is Zone => typeof v === "string" && (ZONES as readonly string[]).includes(v);
export const isAge = (v: unknown): v is VehicleAge => AGES.some((a) => a === v);

export function isVehicleData(data: unknown): data is VehicleData {
  return (
    isRecord(data) &&
    isVehicleClass(data["vehicleClass"]) &&
    (data["fuel"] === undefined || isFuel(data["fuel"])) &&
    (data["regNo"] === undefined || typeof data["regNo"] === "string") &&
    (data["ageCode"] === undefined || isAge(data["ageCode"])) &&
    (data["band"] === undefined || (typeof data["band"] === "number" && Number.isInteger(data["band"]))) &&
    (data["zone"] === undefined || isZone(data["zone"])) &&
    (data["subclass"] === undefined || typeof data["subclass"] === "string")
  );
}

export const defaultVehicleData = (): VehicleData => ({ vehicleClass: DEFAULT_CLASS });

/** The inputs a quote for this vehicle starts with. */
export function inputsOfVehicle(v: VehicleData): Partial<QuoteInputs> {
  const inputs: Partial<QuoteInputs> = {};
  const out = inputs as Record<string, unknown>;
  if (v.zone !== undefined) out["zone"] = v.zone;
  if (v.fuel !== undefined) out["fuel"] = v.fuel;
  if (v.subclass !== undefined) out["subclass"] = v.subclass;
  if (v.ageCode !== undefined) out["vehicle_age"] = v.ageCode;
  if (v.band !== undefined) out[v.fuel === "ev" ? "kw_band" : "cc_band"] = v.band;
  return inputs;
}

/** The data of a new quote for this vehicle (behaviour 1: "Add quote for this vehicle"). */
export function quoteForVehicle(v: VehicleData): QuoteData {
  return { vehicleClass: v.vehicleClass, variant: "comprehensive", inputs: inputsOfVehicle(v), status: "draft" };
}
