// WEB-05 quoting: the `vehicle` card's summary (doc 13 §5): class and an age chip, with the
// quotes under it rolled up. The registration number is the card's title, not in the summary. Pure.
import type { ChildSummary, NamingContext, Summary } from "@chlorofil-os/core";
import { fill, labelText } from "../../../schema-form";
import { t } from "../../../strings";
import { amountText, classLabel, rollup } from "../quote";
import { VEHICLE_TYPE, type VehicleData } from "./data";

export function ageLabel(age: VehicleData["ageCode"]): string | undefined {
  if (age === undefined) return undefined;
  if (typeof age === "number") return fill(t(age === 1 ? "form.age.year" : "form.age.years"), { n: age });
  return labelText(`form.option.inputs.vehicle_age.${age}`, age);
}

export function summarizeVehicle(data: VehicleData, children: readonly ChildSummary[]): Summary {
  const { count, sum } = rollup(children);
  const age = ageLabel(data.ageCode);
  return {
    text: classLabel(data.vehicleClass),
    ...(age === undefined ? {} : { status: { label: age, tone: "neutral" as const } }),
    metrics: [
      { label: t("client.quotes"), value: count },
      ...(count === 0 ? [] : [{ label: t("book.premiumSum"), value: amountText(sum) }]),
    ],
    facts: { "quotes.count": count, "premium.sum": sum, vehicleClass: data.vehicleClass },
  };
}

export function suggestVehicleTitle(ctx: NamingContext): string {
  const k = ctx.siblings.filter((s) => s.type === VEHICLE_TYPE).length + 1;
  return fill(t("vehicle.titleK"), { k });
}
