// WEB-05 quoting: the `vehicle` card type (doc 13 §5): accepts quotes, comparisons and notes.
import type { CardTypeDef } from "@chlorofil-os/core";
import { t } from "../../../strings";
import { vehicleActions } from "./actions";
import { defaultVehicleData, isVehicleData, VEHICLE_TYPE, type VehicleData } from "./data";
import { suggestVehicleTitle, summarizeVehicle } from "./summarize";

export { quoteForVehicle, VEHICLE_TYPE, type VehicleData } from "./data";

export const vehicleType: CardTypeDef<VehicleData> = {
  type: VEHICLE_TYPE,
  label: t("vehicle.label"),
  icon: { name: "car" },
  defaultData: defaultVehicleData,
  isValid: isVehicleData,
  acceptsChildren: ["quote", "comparison", "note"],
  defaultChildType: "quote",
  allowedParents: ["client", "templates"],
  summarize: summarizeVehicle,
  rollupFacts: ["quotes.count"],
  suggestTitle: suggestVehicleTitle,
  actions: vehicleActions,
  // The registration number stays out of the model-readable text.
  describe: (data) => `A ${data.vehicleClass} vehicle; quotes for it are under it.`,
  views: {
    thumbnail: () => import("./view").then((m) => m.vehicleThumbnail),
    full: () => import("./view").then((m) => m.vehicleFull),
  },
};
