/** WEB-05: the quote a renewal starts from: what the ending policy says of the vehicle. Zone and age are asked first; the insured value is typed in the quote. */
import { getCapability } from "@calc-v2/calc-core";
import { getBundle } from "../../tariff-cache";
import { canCalculate } from "./access";
import { isPolicyVariant, isVehicleClass, QUOTE_TYPE, type QuoteData } from "./quote";
import { AGES, inputsOfVehicle, isZone } from "./vehicle/data";
import { ageLabel } from "./vehicle/summarize";

export interface EndingVehicle {
  readonly cover_type: string;
  readonly vehicle_class_code: string;
  readonly fuel_type: string;
  readonly engine_capacity_cc: number | null;
}

/** The band a capacity falls in: above its lower and up to its upper bound. */
function bandOf(vehicleClass: string, cc: number | null): number | undefined {
  if (cc === null) return undefined;
  const band = getBundle()?.rateCard.bands.find((one) => one.vehicleClass === vehicleClass && one.bandKind === "engine_capacity" && cc > Number(one.lower) && (one.upper === undefined || cc <= Number(one.upper)));
  return band === undefined || !/^[1-9]\d*$/.test(band.bandCode) ? undefined : Number(band.bandCode);
}

export interface RenewalChoices {
  readonly zones: readonly string[];
  readonly ages: readonly { readonly value: string; readonly label: string }[];
}

/** What has to be asked before the quote, since the calculator drops later answers while an earlier one is open; undefined when it is off or does not know the vehicle. */
export function renewalChoices({ vehicle_class_code: vehicleClass, cover_type: variant }: EndingVehicle): RenewalChoices | undefined {
  if (!canCalculate() || !isVehicleClass(vehicleClass) || !isPolicyVariant(variant)) return undefined;
  return { zones: getCapability(vehicleClass).zones, ages: AGES.filter((age) => age !== "new").map((age) => ({ value: String(age), label: ageLabel(age) ?? String(age) })) };
}

/** The card type and data of that quote. */
export function quoteForRenewal(vehicle: EndingVehicle, answers: { zone: string; age: string }, insurer: { id: string; name: string } | undefined): { type: string; data: QuoteData } | undefined {
  const { vehicle_class_code: vehicleClass, cover_type: variant, fuel_type: fuel } = vehicle;
  const age = AGES.find((one) => String(one) === answers.age);
  if (!isVehicleClass(vehicleClass) || !isPolicyVariant(variant) || !isZone(answers.zone) || age === undefined) return undefined;
  const { fuels, band, subclass } = getCapability(vehicleClass);
  const held = band === null || fuel === "electric" ? undefined : bandOf(vehicleClass, vehicle.engine_capacity_cc);
  const inputs = inputsOfVehicle({ vehicleClass, zone: answers.zone, ageCode: age, ...(fuels.length === 0 ? {} : { fuel: fuel === "electric" ? "ev" as const : "non-ev" as const }), ...(held === undefined || subclass !== null ? {} : { band: held }) });
  return { type: QUOTE_TYPE, data: { vehicleClass, variant, inputs, status: "draft", ...(insurer === undefined ? {} : { insurerId: insurer.id, insurerName: insurer.name }) } };
}
