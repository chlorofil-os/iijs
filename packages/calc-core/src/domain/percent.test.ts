// CC-01 domain: Percent (specs/15 "## CC-01", LLD tests; doc 10 "12.5% retained, not truncated").
import { describe, expect, it } from "vitest";
import { Percent } from "./index.js";

describe("Percent.of", () => {
  it("round-trips decimal strings, always printing 3 dp", () => {
    expect(Percent.of("18").toString()).toBe("18.000");
    expect(Percent.of("12.5").toString()).toBe("12.500");
    expect(Percent.of("3.283").toString()).toBe("3.283");
    expect(Percent.of("0").toString()).toBe("0.000");
    expect(Percent.of("100").toString()).toBe("100.000");
    expect(Percent.of("0.001").toString()).toBe("0.001");
  });

  it("round-trips its own output", () => {
    for (const text of ["0.000", "12.500", "3.283", "100.000"]) {
      expect(Percent.of(Percent.of(text).toString()).toString()).toBe(text);
    }
  });

  it("rejects a JS number (a type error, and a RangeError at run time)", () => {
    // @ts-expect-error a percentage is built from decimal strings only
    expect(() => Percent.of(18)).toThrow(RangeError);
    // @ts-expect-error a percentage is built from decimal strings only
    expect(() => Percent.of(12.5)).toThrow(RangeError);
  });

  it("rejects exponent form, NaN and other malformed decimals", () => {
    for (const text of ["1e3", "1E-2", "NaN", "Infinity", "", " ", "abc", "18%", " 18", "18 ", "1.", "1.2.3"]) {
      expect(() => Percent.of(text), JSON.stringify(text)).toThrow(RangeError);
    }
  });

  it("rejects more than 3 dp", () => {
    expect(() => Percent.of("1.2345")).toThrow(RangeError);
    expect(() => Percent.of("0.0005")).toThrow(RangeError);
  });

  it("is frozen", () => {
    expect(Object.isFrozen(Percent.of("18"))).toBe(true);
  });
});
