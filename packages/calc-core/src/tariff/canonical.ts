// CC-03 tariff: the canonical serialisation the checksum is taken over (specs/15 "## CC-03" behaviour 7).
// calc-core has no hash function: the caller (AP-06 / TAR-01) computes SHA-256 over the returned string.
import type { RoundingPolicyCode } from "../domain/index.js";
import { joinKey } from "./rate-card.js";
import type { RateCard } from "./rate-card.js";

type Cell = string | number | boolean | null;

function sorted<T>(rows: readonly T[], primaryKey: (row: T) => string, cells: (row: T) => Cell[]): Cell[][] {
  return rows
    .map((row) => ({ key: primaryKey(row), cells: cells(row) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((entry) => entry.cells);
}

/**
 * A deterministic string of the card content: the card code, then the five content tables in a fixed order,
 * rows sorted by primary key, cells in a fixed order, numbers as their fixed-scale strings (rate 3 dp, amount
 * 2 dp, band bounds and parameter values 3 dp). The dates and the checksum itself are not part of it, so two
 * differently ordered inputs of the same content give the same string. The caller encodes it as UTF-8.
 *
 * (confirm) The exact format is not specified (specs/17 "## TAR-01" rule 6 speaks of `\n` separators). It is
 * written to be byte-identical to what the seed runner already hashes (`apps/api/scripts/lib/tariff-card.mjs`
 * `cardChecksum`): one JSON object with `code` and the tables under their database names, each row an array of
 * its columns in table order, rows ordered by their primary key joined with U+0001 and compared by UTF-16 code
 * unit. Any other format would give the seeded cards a second, different checksum.
 */
export function canonicalise(card: RateCard, options: { ncbTransferEnabled?: boolean; rounding?: RoundingPolicyCode } = {}): string {
  return JSON.stringify({
    code: card.rateCardCode,
    // Leave legacy cards byte-for-byte identical to the seed checksum.
    ...(options.ncbTransferEnabled ? { ncb_transfer_enabled: true } : {}),
    ...(options.rounding ? { rounding_policy: options.rounding } : {}),
    bands: sorted(
      card.bands,
      (r) => joinKey(r.vehicleClass, r.bandKind, r.bandCode),
      (r) => [r.vehicleClass, r.bandKind, r.bandCode, r.lower, r.upper ?? null],
    ),
    own_damage_rates: sorted(
      card.ownDamageRates,
      (r) => joinKey(r.vehicleClass, r.zone, r.powertrain, r.subclass, r.ageSlab, r.bandCode),
      (r) => [
        r.vehicleClass,
        r.zone,
        r.powertrain,
        r.subclass,
        r.ageSlab,
        r.bandCode,
        r.rate.toString(),
        r.isReviewRequired,
      ],
    ),
    third_party_amounts: sorted(
      card.thirdPartyAmounts,
      (r) => joinKey(r.vehicleClass, r.component, r.powertrain, r.subclass, r.bandCode, r.tenureYears),
      (r) => [
        r.vehicleClass,
        r.component,
        r.powertrain,
        r.subclass,
        r.bandCode,
        r.tenureYears,
        r.amount.toString(),
        r.isReviewRequired,
      ],
    ),
    parameters: sorted(
      card.parameters,
      (r) => joinKey(r.vehicleClass, r.parameterKey),
      (r) => [r.vehicleClass, r.parameterKey, r.value, r.unit],
    ),
    tax_rules: sorted(
      card.taxRules,
      (r) => joinKey(r.vehicleClass, r.premiumLineCode),
      (r) => [r.vehicleClass, r.premiumLineCode, r.taxGroupCode, r.rate.toString()],
    ),
  });
}
