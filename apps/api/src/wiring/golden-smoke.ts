/**
 * OPS-12 smoke check (doc 20 §9 "Release steps"): one calculation against a golden vector, on the database of the
 * installation, after a release. It prices doc 10 vector G1 through the server's own pricing (QUO-01) on the bundle
 * published for the vector's date, as the system actor, and compares every line and the final premium. It writes
 * nothing. The seed loads the card the vector is priced on (RC-2022-23), so the check holds on every installation.
 */
import type { Database } from "../platform/db/index.js";
import { pricing } from "../quotes/calculation/index.js";

/** A golden vector cut to what the smoke check compares. */
export interface SmokeVector {
  id: string;
  as_of: string;
  rate_card: string;
  request: { vehicle_class: string; policy_variant: "comprehensive" | "liability_only" | "own_damage_only"; inputs: Record<string, unknown> };
  lines: readonly { code: string; amount: string }[];
  final_premium: string;
}

/** Doc 10 G1, as `packages/calc-core/test/vectors/G1.json` holds it; a test keeps the two equal. */
export const SMOKE_VECTOR: SmokeVector = {
  id: "G1",
  as_of: "2023-06-01",
  rate_card: "RC-2022-23",
  request: {
    vehicle_class: "pcv-three-wheeler",
    policy_variant: "comprehensive",
    inputs: { zone: "C", fuel: "non-ev", vehicle_age: 2, subclass: "upto6", insured_value: "100000", ncb_pct: 25, imt23: true, passenger_cover: { count: 3 }, ll_employees: 1 },
  },
  lines: [
    { code: "basic_od", amount: "1260.00" },
    { code: "imt23", amount: "189.00" },
    { code: "ncb", amount: "-362.25" },
    { code: "basic_third_party", amount: "2539.00" },
    { code: "passenger_cover", amount: "3642.00" },
    { code: "legal_liability_employees", amount: "50.00" },
  ],
  final_premium: "8634.95",
};

export type SmokeOutcome = { ok: true; final_premium: string } | { ok: false; differences: string[] };

/** Prices the vector and names every difference from it; an engine or tariff error is a difference too. */
export async function goldenSmoke(db: Database, vector: SmokeVector = SMOKE_VECTOR): Promise<SmokeOutcome> {
  const priced = async () => db.withTransaction({ kind: "system" }, async (trx) => {
    const price = await pricing(trx, vector.as_of);
    return (await price({ ...vector.request, inputs: { ...vector.request.inputs }, rounding: "LINE_HALF_UP" })).result;
  });
  let result: Awaited<ReturnType<typeof priced>>;
  try {
    result = await priced();
  } catch (error) {
    return { ok: false, differences: [`${vector.id} could not be priced: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const differences: string[] = [];
  if (result.meta.rate_card !== vector.rate_card) differences.push(`rate card ${result.meta.rate_card}, expected ${vector.rate_card}`);
  const lines = result.lines.map((line) => `${line.code}=${line.amount}`);
  const expected = vector.lines.map((line) => `${line.code}=${line.amount}`);
  if (lines.join(" ") !== expected.join(" ")) differences.push(`lines ${lines.join(" ")}, expected ${expected.join(" ")}`);
  if (result.totals.final_premium !== vector.final_premium) differences.push(`final premium ${result.totals.final_premium}, expected ${vector.final_premium}`);
  return differences.length === 0 ? { ok: true, final_premium: result.totals.final_premium } : { ok: false, differences };
}
