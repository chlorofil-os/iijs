/**
 * IAM-01 users, contact normalisation and the user id (specs/16 "## IAM-01" behaviours 1 and 2).
 * Pure functions: no database.
 */
import { describe, expect, it } from "vitest";
import { normaliseEmail, normaliseMobile, uuidV7 } from "./index.js";

describe("normaliseMobile", () => {
  it.each([
    ["9876543210", "+919876543210"],
    ["98765 43210", "+919876543210"],
    ["+91 98765-43210", "+919876543210"],
    ["+919876543210", "+919876543210"],
    ["919876543210", "+919876543210"],
    ["09876543210", "+919876543210"],
    ["(987) 654.3210", "+919876543210"],
    ["6000000000", "+916000000000"],
  ])("stores %s in E.164 as %s", (input, expected) => {
    expect(normaliseMobile(input)).toBe(expected);
  });

  it.each([
    ["5876543210", "starts with 5"],
    ["987654321", "nine digits"],
    ["98765432101", "eleven digits without a leading 0"],
    ["+19876543210", "another country code"],
    ["98765432a0", "a letter"],
    ["", "empty"],
  ])("refuses %s (%s)", (input) => {
    expect(normaliseMobile(input)).toBeUndefined();
  });
});

describe("normaliseEmail", () => {
  it("lower-cases and trims an address", () => {
    expect(normaliseEmail("  Asha.Rao@Example.IN ")).toBe("asha.rao@example.in");
  });

  it.each([
    ["no-at-sign.example.in"],
    ["two words@example.in"],
    ["@example.in"],
    ["asha@"],
    [`${"a".repeat(250)}@x.in`],
  ])("refuses %s", (input) => {
    expect(normaliseEmail(input)).toBeUndefined();
  });
});

describe("uuidV7", () => {
  const V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it("is a version 7, variant RFC 9562 UUID", () => {
    for (let i = 0; i < 100; i += 1) expect(uuidV7()).toMatch(V7);
  });

  it("carries the Unix milliseconds in its first 48 bits", () => {
    expect(uuidV7(0x0123456789ab).slice(0, 13)).toBe("01234567-89ab");
  });

  it("sorts by creation time and does not repeat", () => {
    const ids = [uuidV7(1_700_000_000_000), uuidV7(1_700_000_000_001), uuidV7(1_700_000_001_000)];
    expect([...ids].sort()).toEqual(ids);
    const many = new Set(Array.from({ length: 1000 }, () => uuidV7(1_700_000_000_000)));
    expect(many.size).toBe(1000);
  });
});
