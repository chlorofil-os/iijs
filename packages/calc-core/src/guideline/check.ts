// CC-04 guideline: rule lookup, the override check and the capability rules (specs/15 "## CC-04" behaviour 1,
// 2, 3, 6, 8; doc 03 §7A).
import type { VehicleClass } from "../domain/index.js";
import { toThousandths } from "./decimal.js";
import type { Violation } from "./errors.js";
import { GuidelineViolationError } from "./errors.js";
import type { OverrideRule, RegulatoryGuideline, TargetKind } from "./guideline.js";
import type { InsurerOverrideCard } from "./override-card.js";

const ANY = "*";

/** The rule of `(class, kind, key)` in the lookup order, or undefined when the guideline has none. */
function lookupRule(
  g: RegulatoryGuideline,
  cls: VehicleClass | "*",
  kind: TargetKind,
  key: string,
): OverrideRule | undefined {
  const order: Array<[string, string]> = [
    [cls, key],
    [cls, ANY],
    [ANY, key],
    [ANY, ANY],
  ];
  for (const [ruleClass, ruleKey] of order) {
    const rule = g.overrideRules.find(
      (r) => r.targetKind === kind && r.vehicleClass === ruleClass && r.targetKey === ruleKey,
    );
    if (rule !== undefined) return rule;
  }
  return undefined;
}

/**
 * The rule for `(class, kind, key)`: `(class, key)`, then `(class, '*')`, then `('*', key)`, then `('*', '*')`
 * within the kind. (confirm) The order mirrors the tax-rule order of OQ-36; docs 03 and 05 do not state it for
 * override rules. (confirm) No rule found means `locked` (fail closed): a synthetic locked rule is returned.
 * For `own_damage_rate` and `od_discount_percent` the key is the registration zone of the row, as the publication
 * check of migration 0004 (`insurer_override_cards_guard`) matches it.
 */
export function findOverrideRule(
  g: RegulatoryGuideline,
  cls: VehicleClass | "*",
  kind: TargetKind,
  key: string,
): OverrideRule {
  return (
    lookupRule(g, cls, kind, key) ??
    Object.freeze({ vehicleClass: cls, targetKind: kind, targetKey: key, mutability: "locked" as const })
  );
}

function compare(a: string, b: string): number {
  const left = toThousandths(a);
  const right = toThousandths(b);
  if (left === null || right === null) throw new RangeError(`not a decimal string: ${a} / ${b}`);
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Checks one override against its rule. `locked`: any override is a violation. `bounded`: `min ≤ value ≤ max`,
 * bounds inclusive, a missing bound is open. `overridable`: accepted. Returns the violation or null.
 * `value` is a decimal string with at most 3 dp.
 */
export function checkOverride(
  g: RegulatoryGuideline,
  cls: VehicleClass | "*",
  kind: TargetKind,
  key: string,
  value: string,
): Violation | null {
  const rule = findOverrideRule(g, cls, kind, key);
  const base = { vehicleClass: cls, targetKind: kind, targetKey: key, mutability: rule.mutability, value };
  const bounds = { ...(rule.min !== undefined ? { min: rule.min } : {}), ...(rule.max !== undefined ? { max: rule.max } : {}) };
  const where = `guideline ${g.guidelineCode}: ${kind} ${key} for ${cls}`;
  switch (rule.mutability) {
    case "overridable":
      return null;
    case "locked":
      return { ...base, message: `${where} is locked and cannot be overridden` };
    case "bounded": {
      const belowMin = rule.min !== undefined && compare(value, rule.min) < 0;
      const aboveMax = rule.max !== undefined && compare(value, rule.max) > 0;
      if (!belowMin && !aboveMax) return null;
      return {
        ...base,
        ...bounds,
        message: `${where}: ${value} is outside [${rule.min ?? "-inf"}, ${rule.max ?? "+inf"}]`,
      };
    }
  }
}

/** `checkOverride` that throws GuidelineViolationError (the runtime check of behaviour 8). */
export function assertOverride(
  g: RegulatoryGuideline,
  cls: VehicleClass | "*",
  kind: TargetKind,
  key: string,
  value: string,
): void {
  const violation = checkOverride(g, cls, kind, key, value);
  if (violation !== null) throw new GuidelineViolationError(violation);
}

/**
 * The target kind and key an OD row is checked under at publication (`checkOverrideCard`), as migration 0004
 * (`insurer_override_cards_guard`) matches it: the key is the row's zone, so a "-" row falls to the `'*'` rules.
 * (confirm) A wildcard-zone row is therefore not held to zone-specific rules here; the runtime check in
 * `resolveOwnDamageRate` uses the cell's zone and refuses such a row for a zone whose rule it breaks.
 */
export function odRowTarget(row: InsurerOverrideCard["ownDamageOverrides"][number]): {
  kind: TargetKind;
  key: string;
} {
  return { kind: row.mode === "discount_percent" ? "od_discount_percent" : "own_damage_rate", key: row.zone };
}

/** Every OD and parameter row of the card checked against the guideline; empty when all pass. */
export function checkOverrideCard(g: RegulatoryGuideline, o: InsurerOverrideCard): Violation[] {
  const violations: Violation[] = [];
  for (const row of o.ownDamageOverrides) {
    const { kind, key } = odRowTarget(row);
    const violation = checkOverride(g, row.vehicleClass, kind, key, row.value.toString());
    if (violation !== null) violations.push(violation);
  }
  for (const row of o.parameterOverrides) {
    const violation = checkOverride(g, row.vehicleClass, "parameter", row.parameterKey, row.value);
    if (violation !== null) violations.push(violation);
  }
  return violations;
}

/**
 * False when a `capability` rule switches the capability off for the class: a `locked` or `bounded` rule with
 * `max ≤ 0`. No rule means the capability stays as CC-05 defines it (a guideline can only narrow, never add).
 * (confirm) The encoding of "off" as `max = 0` is this document's choice (specs/15 CC-04 behaviour 6).
 */
export function isCapabilityAllowed(g: RegulatoryGuideline, cls: VehicleClass, capabilityKey: string): boolean {
  const rule = lookupRule(g, cls, "capability", capabilityKey);
  if (rule === undefined || rule.mutability === "overridable" || rule.max === undefined) return true;
  return compare(rule.max, "0") > 0;
}

/**
 * The upper bound a `bounded` capability rule puts on a numeric capability (for example the employee maximum),
 * rounded down to a whole number; undefined when there is no such rule.
 */
export function capabilityMax(g: RegulatoryGuideline, cls: VehicleClass, capabilityKey: string): number | undefined {
  const rule = lookupRule(g, cls, "capability", capabilityKey);
  if (rule === undefined || rule.mutability !== "bounded" || rule.max === undefined) return undefined;
  const thousandths = toThousandths(rule.max);
  if (thousandths === null) return undefined;
  const whole = thousandths >= 0n ? thousandths / 1000n : -((-thousandths + 999n) / 1000n);
  return Number(whole);
}

/**
 * The guideline as CC-05 `effectiveCapability` takes it (`RegulatoryGuideline_Like`), so that CC-05 does not
 * import this unit (specs/14 §3.1). Structurally typed: no import of CC-05 is needed here.
 */
export function capabilityView(g: RegulatoryGuideline): {
  isCapabilityAllowed(cls: VehicleClass, capabilityKey: string): boolean;
  capabilityMax(cls: VehicleClass, capabilityKey: string): number | undefined;
} {
  return Object.freeze({
    isCapabilityAllowed: (cls: VehicleClass, key: string) => isCapabilityAllowed(g, cls, key),
    capabilityMax: (cls: VehicleClass, key: string) => capabilityMax(g, cls, key),
  });
}
