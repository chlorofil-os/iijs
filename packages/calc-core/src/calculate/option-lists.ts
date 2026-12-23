// CC-10 calculate: the option lists validateRequest checks against, when the caller does not pass them.
import type { OptionLists } from "../capability/index.js";
import type { VehicleClass } from "../domain/index.js";
import type { Parameter, RateCard } from "../tariff/index.js";

const DECIMAL = /^\d+(?:\.\d{1,3})?$/;

function plain(value: string): string {
  return value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
}

function suffixes(rows: readonly Parameter[], prefix: string, extra: readonly string[]): string[] {
  const values = new Set(extra);
  for (const row of rows) {
    if (!row.parameterKey.startsWith(prefix)) continue;
    const suffix = row.parameterKey.slice(prefix.length);
    if (DECIMAL.test(suffix)) values.add(plain(suffix));
  }
  // Numeric order without floats: by length of the whole part, then as text.
  return [...values].sort((a, b) => {
    const [aw = "", af = ""] = a.split(".");
    const [bw = "", bf = ""] = b.split(".");
    return aw.length - bw.length || (aw < bw ? -1 : aw > bw ? 1 : af < bf ? -1 : af > bf ? 1 : 0);
  });
}

/**
 * The option lists of a class, derived from the card's parameters (class rows, `'*'` rows and the permitted
 * insurer rows). (confirm) The stored card has no option-list table (doc 05 §4; the seed's `option_lists` is not
 * loaded), so the lists are read from parameter keys; CC-11 `option_lists` checks the same keys:
 * - NCB: `ncb_options.<percent>` (+ "0"); loading: `loading_options.<percent>` (+ "0");
 * - voluntary deductible: the `<amount>` of `voluntary_deductible_percent.<amount>` (+ "0");
 * - car passenger cover: the `<amount>` of `personal_accident_per_passenger.<amount>`;
 * - commercial discount: 0 to 100 (calc-rules §2 item 6).
 * A caller that holds the lists (CAT-01) passes them in the bundle instead.
 */
export function optionListsOf(card: RateCard, cls: VehicleClass, overrides: readonly Parameter[] = []): OptionLists {
  const rows = [...card.parameters, ...overrides].filter((p) => p.vehicleClass === cls || p.vehicleClass === "*");
  return Object.freeze({
    ncbPercents: suffixes(rows, "ncb_options.", ["0"]),
    loadingPercents: suffixes(rows, "loading_options.", ["0"]),
    discountPercentRange: Object.freeze({ min: "0", max: "100" }),
    voluntaryDeductibles: suffixes(rows, "voluntary_deductible_percent.", ["0"]),
    passengerCoverAmounts: suffixes(rows, "personal_accident_per_passenger.", []),
  });
}
