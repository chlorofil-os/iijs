// WEB-05 quoting: the `comparison` card type (doc 13 §5): holds its saved quotes only; Plus makes
// no sense on it (`controls.add: "never"`), a column is saved from the view.
import type { CardTypeDef } from "@chlorofil-os/core";
import { t } from "../../../strings";
import { capUtf8, classLabel, describeInputs, variantLabel } from "../quote";
import { comparisonActions } from "./actions";
import { COMPARISON_TYPE, type ComparisonData, copyComparisonData, defaultComparisonData, isComparisonData } from "./data";
import { suggestComparisonTitle, summarizeComparison } from "./summarize";

export { COMPARISON_TYPE, type ComparisonData, comparisonForVehicle } from "./data";

export const comparisonType: CardTypeDef<ComparisonData> = {
  type: COMPARISON_TYPE,
  label: t("comparison.label"),
  icon: { name: "columns-3" },
  defaultData: defaultComparisonData,
  isValid: isComparisonData,
  copyData: copyComparisonData,
  acceptsChildren: ["quote"],
  defaultChildType: "quote",
  allowedParents: ["book", "vehicle", "templates"],
  controls: { add: "never" },
  summarize: summarizeComparison,
  rollupFacts: ["quotes.count"],
  suggestTitle: suggestComparisonTitle,
  actions: comparisonActions,
  describe: (data) => {
    const names = data.insurerIds.map((id) => data.insurerNames?.[id] ?? id);
    return capUtf8(
      `Comparison of ${classLabel(data.vehicleClass)} (${variantLabel(data.variant)}) across ${String(names.length)} insurers` +
        (names.length === 0 ? "." : `: ${names.join(", ")}.`) +
        ` Inputs: ${describeInputs(data.inputs)}.`,
    );
  },
  views: {
    thumbnail: () => import("./view").then((m) => m.comparisonThumbnail),
    full: () => import("./view").then((m) => m.comparisonFull),
  },
};
