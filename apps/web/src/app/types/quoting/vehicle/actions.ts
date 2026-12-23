// WEB-05 quoting: the `vehicle` card's action `setVehicle` (doc 13 §5). Pure. Another class
// clears the answers that depend on it (fuel, band, zone, subclass).
import { type CardActionDef, cardAction } from "@chlorofil-os/core";
import { t } from "../../../strings";
import { isVehicleClass } from "../quote";
import { isAge, isFuel, isZone, REG_NO, type VehicleData } from "./data";

const setVehicle = cardAction({
  title: "Set the vehicle's details",
  description:
    "Sets the vehicle's class (vehicleClass), fuel (non-ev, ev, bio-fuel), registration number (regNo), " +
    "age (ageCode: new, 1-10, over10), band (1-based), zone (A, B, C) and subclass. Null clears a member.",
  inputSchema: {
    type: "object",
    properties: {
      vehicleClass: { type: "string" },
      fuel: { type: ["string", "null"] },
      regNo: { type: ["string", "null"] },
      ageCode: { type: ["string", "integer", "null"] },
      band: { type: ["integer", "null"], minimum: 1 },
      zone: { type: ["string", "null"] },
      subclass: { type: ["string", "null"] },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  run(data: VehicleData, args) {
    const out: Record<string, unknown> = { ...data };
    if (args.vehicleClass !== undefined) {
      if (!isVehicleClass(args.vehicleClass)) throw new Error(t("quote.error.badClass"));
      if (args.vehicleClass !== data.vehicleClass) {
        out["vehicleClass"] = args.vehicleClass;
        for (const key of ["fuel", "band", "zone", "subclass"]) delete out[key];
      }
    }
    const put = (key: string, value: unknown, ok: (v: unknown) => boolean, word: Parameters<typeof t>[0]) => {
      if (value === undefined) return;
      if (value === null || value === "") {
        delete out[key];
        return;
      }
      if (!ok(value)) throw new Error(t(word));
      out[key] = value;
    };
    put("fuel", args.fuel, isFuel, "vehicle.error.fuel");
    put(
      "regNo",
      typeof args.regNo === "string" ? args.regNo.toUpperCase().replace(/[\s-]+/g, "") : args.regNo,
      (v) => typeof v === "string" && REG_NO.test(v),
      "quote.vehicleNoInvalid",
    );
    put("ageCode", args.ageCode, isAge, "vehicle.error.age");
    put("band", args.band, (v) => typeof v === "number" && Number.isInteger(v) && v >= 1, "vehicle.error.band");
    put("zone", args.zone, isZone, "vehicle.error.zone");
    put("subclass", args.subclass, (v) => typeof v === "string", "vehicle.error.subclass");
    const next = out as unknown as VehicleData;
    const changed = JSON.stringify(next) !== JSON.stringify(data);
    return { data: changed ? next : data, result: { changed } };
  },
});

export const vehicleActions: Readonly<Record<string, CardActionDef<VehicleData>>> = { setVehicle };
