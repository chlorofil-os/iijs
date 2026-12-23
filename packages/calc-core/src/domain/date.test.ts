// CC-01 domain: IsoDate (specs/15 "## CC-01" behaviour 5).
import { describe, expect, it } from "vitest";
import { compareIsoDate, parseIsoDate } from "./index.js";
import type { IsoDate } from "./index.js";

describe("parseIsoDate", () => {
  it("returns a valid YYYY-MM-DD date unchanged", () => {
    const date: IsoDate = parseIsoDate("2026-12-10");
    expect(date).toBe("2026-12-10");
    expect(parseIsoDate("2025-09-22")).toBe("2025-09-22");
    expect(parseIsoDate("2026-01-31")).toBe("2026-01-31");
    expect(parseIsoDate("2026-04-30")).toBe("2026-04-30");
  });

  it("rejects a date that is not on the calendar", () => {
    expect(() => parseIsoDate("2026-02-30")).toThrow(RangeError);
    expect(() => parseIsoDate("2026-02-29")).toThrow(RangeError);
    expect(() => parseIsoDate("2026-04-31")).toThrow(RangeError);
    expect(() => parseIsoDate("2026-13-01")).toThrow(RangeError);
    expect(() => parseIsoDate("2026-00-10")).toThrow(RangeError);
    expect(() => parseIsoDate("2026-01-00")).toThrow(RangeError);
    expect(() => parseIsoDate("2026-01-32")).toThrow(RangeError);
  });

  it("applies the leap-year rule", () => {
    expect(parseIsoDate("2024-02-29")).toBe("2024-02-29");
    expect(parseIsoDate("2000-02-29")).toBe("2000-02-29");
    expect(() => parseIsoDate("2100-02-29")).toThrow(RangeError);
    expect(() => parseIsoDate("2025-02-29")).toThrow(RangeError);
  });

  it("rejects any other format", () => {
    for (const text of [
      "",
      "2026-2-3",
      "2026-12-1",
      "26-12-10",
      "2026/12/10",
      "10-12-2026",
      "20261210",
      "2026-12-10T00:00:00Z",
      " 2026-12-10",
      "2026-12-10 ",
      "2026-12-10\n",
      "abcd-ef-gh",
    ]) {
      expect(() => parseIsoDate(text), JSON.stringify(text)).toThrow(RangeError);
    }
  });

  it("rejects a value that is not a string", () => {
    // @ts-expect-error a date is a string
    expect(() => parseIsoDate(20261210)).toThrow(RangeError);
    // @ts-expect-error a date is a string, never a Date object
    expect(() => parseIsoDate(new Date(0))).toThrow(RangeError);
  });
});

describe("compareIsoDate", () => {
  it("orders dates as -1, 0 or 1", () => {
    expect(compareIsoDate("2025-09-21", "2025-09-22")).toBe(-1);
    expect(compareIsoDate("2025-09-22", "2025-09-21")).toBe(1);
    expect(compareIsoDate("2025-09-22", "2025-09-22")).toBe(0);
    expect(compareIsoDate("2025-12-31", "2026-01-01")).toBe(-1);
    expect(compareIsoDate("2026-10-01", "2026-09-30")).toBe(1);
    expect(compareIsoDate("0999-12-31", "1000-01-01")).toBe(-1);
  });

  it("validates both dates before comparing", () => {
    expect(() => compareIsoDate("2026-02-30", "2026-03-01")).toThrow(RangeError);
    expect(() => compareIsoDate("2026-03-01", "2026-02-30")).toThrow(RangeError);
    expect(() => compareIsoDate("2026-3-1", "2026-03-01")).toThrow(RangeError);
  });
});
