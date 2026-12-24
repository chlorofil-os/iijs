// WEB-05 quoting: registers the five quoting card types with the host's registry (WEB-01) before
// the mount. `book` is the root type, so a fresh workspace is a usable book (the host's stand-in
// root is registered only when no unit registered `book`).
import { registerType } from "../../host";
import { bookType } from "./book";
import { clientType } from "./client";
import { comparisonType } from "./comparison";
import { quoteType } from "./quote";
import { vehicleType } from "./vehicle";

let registered = false;

/** Registers `book`, `client`, `vehicle`, `quote` and `comparison`, once. */
export function registerQuotingTypes(): void {
  if (registered) return;
  registerType(bookType);
  registerType(clientType);
  registerType(vehicleType);
  registerType(quoteType);
  registerType(comparisonType);
  registered = true;
}
export { canCalculate, setQuoteAccess } from "./access";
export { Breakdown, Documents, snapshotOfServerQuote } from "./quote-page";
export type { Snapshot } from "./quote-page";
export { type EndingVehicle, quoteForRenewal, type RenewalChoices, renewalChoices } from "./renewal";
// The card types and quote data the assistant (WEB-12) builds and checks proposals with.
export { clientType } from "./client";
export { classFormFor, defaultQuoteData, type QuoteData, quoteType } from "./quote";
export { vehicleType } from "./vehicle";
