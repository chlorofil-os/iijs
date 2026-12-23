// CC-03 tariff: ParamBag, the typed read of the card's parameters (specs/15 "## CC-03" behaviour 5; doc 03 §7A).
// There is no default value in code: a key that does not resolve throws.
import { Money, Percent } from "../domain/index.js";
import type { VehicleClass } from "../domain/index.js";
import { MissingTariffError } from "./errors.js";
import { fromThousandths, toThousandths } from "./rate-card.js";
import type { Parameter, RateCard } from "./rate-card.js";

export interface ParamBag {
  money(key: string): Money;
  percent(key: string): Percent;
  int(key: string): number;
  has(key: string): boolean;
}

const ALL_CLASSES = "*";
const THOUSAND = 1000n;
const TEN = 10n;

/**
 * The parameters of one class: a key resolves as the class row, then the `'*'` row; `overrides` (insurer
 * parameter overrides already checked by CC-04) replace the base value.
 *
 * (confirm) An override row is taken when its class is `cls` or `'*'` (class row first), and any override of a
 * key wins over any base row of that key. The specs say only that overrides replace the base value.
 * (confirm) A read checks the unit of the row: `money` reads `rupees`, `percent` reads `percent`, `int` reads
 * `count` or `kg`. A row of another unit, a rupee value with a third decimal or a count that is not whole is a
 * malformed parameter and throws MissingTariffError (specs/15 "## CC-12" Errors), as a missing key does.
 */
export function buildParamBag(card: RateCard, cls: VehicleClass, overrides?: Parameter[]): ParamBag {
  const resolved = new Map<string, Parameter>();
  // Laid weakest first, so the last write of a key is the row that wins.
  const layers: Array<[readonly Parameter[], string]> = [
    [card.parameters, ALL_CLASSES],
    [card.parameters, cls],
    [overrides ?? [], ALL_CLASSES],
    [overrides ?? [], cls],
  ];
  for (const [parameters, vehicleClass] of layers) {
    for (const parameter of parameters) {
      if (parameter.vehicleClass === vehicleClass) resolved.set(parameter.parameterKey, parameter);
    }
  }

  function malformed(key: string, reason: string): never {
    throw new MissingTariffError(`rate card ${card.rateCardCode}: parameter ${key} for ${cls}: ${reason}`);
  }

  function read(key: string, units: ReadonlyArray<Parameter["unit"]>): bigint {
    const parameter = resolved.get(key);
    if (parameter === undefined) return malformed(key, "missing");
    if (!units.includes(parameter.unit)) {
      return malformed(key, `unit is ${parameter.unit}, not ${units.join(" or ")}`);
    }
    const thousandths = toThousandths(parameter.value);
    if (thousandths === null) return malformed(key, "value is not a decimal string with at most 3 dp");
    return thousandths;
  }

  return Object.freeze({
    money(key: string): Money {
      const thousandths = read(key, ["rupees"]);
      if (thousandths % TEN !== 0n) return malformed(key, "a rupee value has more than 2 dp");
      return Money.of(fromThousandths(thousandths, 2));
    },
    percent(key: string): Percent {
      return Percent.of(fromThousandths(read(key, ["percent"]), 3));
    },
    int(key: string): number {
      const thousandths = read(key, ["count", "kg"]);
      if (thousandths % THOUSAND !== 0n) return malformed(key, "value is not a whole number");
      const whole = Number(thousandths / THOUSAND);
      if (!Number.isSafeInteger(whole)) return malformed(key, "value is not a safe integer");
      return whole;
    },
    has(key: string): boolean {
      return resolved.has(key);
    },
  });
}
