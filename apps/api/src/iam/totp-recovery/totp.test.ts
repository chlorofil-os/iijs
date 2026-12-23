/** IAM-08 the TOTP algorithm: the SHA-1 vectors of RFC 6238 appendix B, the drift and the address. */
import { describe, expect, it } from "vitest";
import { normaliseRecoveryCode } from "./recovery.js";
import { matchTotp, newTotpSecret, otpauthUri, totpCode, totpCounter } from "./totp.js";

const RFC_SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const equal = (a: string, b: string): boolean => a === b;

describe("totp", () => {
  it.each([[59, "287082"], [1111111109, "081804"], [1111111111, "050471"], [1234567890, "005924"], [2000000000, "279037"], [20000000000, "353130"]])(
    "gives the RFC 6238 code at %i",
    (seconds, code) => expect(totpCode(RFC_SEED, totpCounter(new Date(seconds * 1000)))).toBe(code),
  );

  it("accepts one step of drift either way and no more", () => {
    const now = new Date(1_800_000_000_000);
    const at = totpCounter(now);
    const accepted = [-2, -1, 0, 1, 2].map((step) => matchTotp(RFC_SEED, totpCode(RFC_SEED, at + step), equal, now));
    expect(accepted).toEqual([undefined, at - 1, at, at + 1, undefined]);
  });

  it("writes an address an authenticator app reads", () => {
    const secret = newTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const uri = new URL(otpauthUri({ secret, issuer: "Calc: v2", account: "a b@x.test" }));
    expect(uri.searchParams.get("secret")).toBe(secret);
    expect(uri.searchParams.get("issuer")).toBe("Calc  v2");
    expect(uri.href).toContain("a%20b%40x.test");
  });

  it("reads a recovery code as people type it", () => {
    expect(normaliseRecoveryCode(" abcde-fgh10 ")).toBe("ABCDEFGH10");
    expect(normaliseRecoveryCode("oIl23 45678")).toBe("0112345678");
  });
});
