// WEB-06 auth-ui tests: the second step offers enrolment only to a user who holds no factor.
import { describe, expect, it } from "vitest";
import { hasSecondFactor } from "./factors";

describe("hasSecondFactor", () => {
  it("is false for a user without passkeys, authenticator or recovery codes", () => {
    expect(hasSecondFactor({ passkeys: 0, totp: false, recovery_codes_left: 0, linked_accounts: [] })).toBe(false);
    expect(hasSecondFactor({})).toBe(false);
  });

  it("is true when any one factor is held", () => {
    expect(hasSecondFactor({ passkeys: 1, totp: false, recovery_codes_left: 0 })).toBe(true);
    expect(hasSecondFactor({ passkeys: 0, totp: true, recovery_codes_left: 0 })).toBe(true);
    expect(hasSecondFactor({ passkeys: 0, totp: false, recovery_codes_left: 3 })).toBe(true);
  });

  it("treats unknown factors as held, so the screen falls back to asking for one", () => {
    expect(hasSecondFactor(undefined)).toBe(true);
    expect(hasSecondFactor(null)).toBe(true);
  });
});
