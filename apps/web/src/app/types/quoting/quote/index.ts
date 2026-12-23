// WEB-05 quoting: the `quote` card type (specs/19 "## WEB-05"; doc 13 §4, §5). Its pure parts
// (data, summary, actions) are view-free; the full view is the calculator, loaded lazily so the
// type's definition and actions are available before any React code is.
import type { CardTypeDef } from "@chlorofil-os/core";
import { t } from "../../../strings";
import { quoteActions } from "./actions";
import { copyQuoteData, defaultQuoteData, isQuoteData, type QuoteData } from "./data";
import { capUtf8, describeInputs } from "./describe";
import { classLabel, QUOTE_TYPE, suggestQuoteTitle, summarizeQuote, variantLabel } from "./summarize";

export { capUtf8, DESCRIBE_MAX_BYTES, describeInputs } from "./describe";

export { adoptedData } from "./actions";
export { applyInput, pricePreview, problemOf, type QuoteDraft, requestOf, snapshotOfResult, snapshotOfServerQuote } from "./calc";
export {
  copyQuoteData,
  DEFAULT_CLASS,
  defaultQuoteData,
  formValueOf,
  isPolicyVariant,
  isQuoteData,
  isRecord,
  isSnapshot,
  isVehicleClass,
  POLICY_VARIANTS,
  type QuoteData,
  type QuoteProblem,
  type QuoteStatus,
  shownSnapshot,
  type Snapshot,
  type SnapshotLine,
  type SnapshotTotals,
  VEHICLE_CLASSES,
  withoutUndefined,
} from "./data";
export { amountRange, fromPaise, sameAmount, subtractAmounts, sumAmounts, toPaise } from "./decimal";
export { type ClassForm, classFormFor } from "./schema";
export { amountText, classLabel, QUOTE_TYPE, rollup, summarizeQuote, variantLabel } from "./summarize";

/** The parent types a quote may live under (doc 13 §5 placement). */
const QUOTE_PARENTS = ["book", "client", "vehicle", "comparison", "templates", "renewal-ref"];

export const quoteType: CardTypeDef<QuoteData> = {
  type: QUOTE_TYPE,
  label: t("quote.label"),
  icon: { name: "calculator" },
  defaultData: () => defaultQuoteData(),
  isValid: isQuoteData,
  copyData: copyQuoteData,
  acceptsChildren: false,
  allowedParents: QUOTE_PARENTS,
  summarize: (data) => summarizeQuote(data),
  rollupFacts: ["quotes.count"],
  suggestTitle: suggestQuoteTitle,
  actions: quoteActions,
  describe: (data) =>
    capUtf8(
      `Quote for ${classLabel(data.vehicleClass)}, ${variantLabel(data.variant)}, status ${data.status}` +
        (data.insurerName === undefined ? " on the base tariff." : ` with ${data.insurerName}.`) +
        ` Inputs: ${describeInputs(data.inputs)}.` +
        (data.preview === undefined ? "" : ` Final premium ${data.preview.totals.final_premium} (${data.status === "verified" ? "saved" : "preview"}).`),
    ),
  messages: { invalidData: t("quote.invalidData") },
  // Nothing to release: the tariff cache is shared, and a domain quote is never deleted from here.
  onDelete: () => undefined,
  views: {
    thumbnail: () => import("./view").then((m) => m.quoteThumbnail),
    full: () => import("./view").then((m) => m.quoteFull),
  },
};
