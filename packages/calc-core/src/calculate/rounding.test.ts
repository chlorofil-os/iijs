import { expect, it } from "vitest";
import { resolveRounding } from "./calculate.js";

it("resolves card and explicit defaults without leaking another insurer's rounding", () => {
  expect(resolveRounding(undefined, {})).toBe("LINE_HALF_UP");
  const bundle = { rateCardRounding: "WHOLE_RUPEE_HALF_UP", insurerRounding: "END_HALF_UP" } as const;
  expect(resolveRounding(undefined, bundle)).toBe("WHOLE_RUPEE_HALF_UP");
  expect(resolveRounding("LINE_HALF_UP", bundle)).toBe("LINE_HALF_UP");
});
