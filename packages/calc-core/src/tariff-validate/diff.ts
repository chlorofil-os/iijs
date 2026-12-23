// CC-11 tariff-validate: cell-by-cell difference of two rate cards (specs/15 "## CC-11" `diff_previous`; doc 03
// §10 item 5), for human sign-off.
import type { RateCard } from "../tariff/index.js";
import { fromThousandths, keyText, thousandths } from "./report.js";
import type { DiffEntry } from "./report.js";

interface Cell {
  value: string;
  numeric: boolean;
}

function cells(card: RateCard): Map<string, Map<string, Cell>> {
  const tables = new Map<string, Map<string, Cell>>();
  const put = (table: string, key: string, value: string, numeric: boolean) => {
    const rows = tables.get(table) ?? new Map<string, Cell>();
    rows.set(key, { value, numeric });
    tables.set(table, rows);
  };
  for (const b of card.bands) {
    put("bands", keyText(b.vehicleClass, b.bandKind, b.bandCode), `${b.lower}..${b.upper ?? ""}`, false);
  }
  for (const r of card.ownDamageRates) {
    put("own_damage_rates", keyText(r.vehicleClass, r.zone, r.powertrain, r.subclass, r.ageSlab, r.bandCode), r.rate.toString(), true);
  }
  for (const r of card.thirdPartyAmounts) {
    put(
      "third_party_amounts",
      keyText(r.vehicleClass, r.component, r.powertrain, r.subclass, r.bandCode, r.tenureYears),
      r.amount.toString(),
      true,
    );
  }
  for (const p of card.parameters) put("parameters", keyText(p.vehicleClass, p.parameterKey), p.value, true);
  for (const r of card.taxRules) {
    put("tax_rules", keyText(r.vehicleClass, r.premiumLineCode), `${r.taxGroupCode} ${r.rate.toString()}`, false);
  }
  return tables;
}

/** (to − from) / from × 100 at 3 dp HALF_UP; undefined when `from` is zero or a value is not a number. */
function changePercent(from: string, to: string): string | undefined {
  const a = thousandths(from);
  const b = thousandths(to);
  if (a === null || b === null || a === 0n) return undefined;
  // (b − a) / a × 100, in thousandths: (b − a) × 100 000 / a, rounded half away from zero.
  const numerator = (b - a) * 100_000n;
  const negative = (numerator < 0n) !== (a < 0n);
  const n = numerator < 0n ? -numerator : numerator;
  const d = a < 0n ? -a : a;
  const q = (2n * n + d) / (2n * d);
  return fromThousandths(negative ? -q : q);
}

/** Each added, removed or changed cell between `a` (older) and `b` (newer), tables in a fixed order. */
export function diffRateCards(a: RateCard, b: RateCard): DiffEntry[] {
  const before = cells(a);
  const after = cells(b);
  const out: DiffEntry[] = [];
  for (const table of ["bands", "own_damage_rates", "third_party_amounts", "parameters", "tax_rules"]) {
    const x = before.get(table) ?? new Map<string, Cell>();
    const y = after.get(table) ?? new Map<string, Cell>();
    const keys = [...new Set([...x.keys(), ...y.keys()])].sort();
    for (const key of keys) {
      const from = x.get(key);
      const to = y.get(key);
      if (from !== undefined && to !== undefined && from.value === to.value) continue;
      const entry: { -readonly [K in keyof DiffEntry]: DiffEntry[K] } = { table, key };
      if (from !== undefined) entry.from = from.value;
      if (to !== undefined) entry.to = to.value;
      if (from !== undefined && to !== undefined && from.numeric) {
        const change = changePercent(from.value, to.value);
        if (change !== undefined) entry.changePercent = change;
      }
      out.push(Object.freeze(entry));
    }
  }
  return out;
}
