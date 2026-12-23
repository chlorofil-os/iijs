/** COM-03: the worked figures of doc 04 and the edges of the threshold, without a database. */
import { describe, expect, it } from "vitest";
import { computeCommission, computeGst, computePayable, computeTds } from "./index.js";

const terms = { basis: "own_damage_third_party", ownDamagePercent: "10", thirdPartyPercent: "15", netPremiumPercent: "0", flatAmount: "0.00" } as const;
const rate = { ratePercent: "2", thresholdAmount: "20000.00", catchUpOnCrossing: true };
const tds = (commissionAmount: string, cumulativeBefore: string, tdsSoFar = "0.00", change: object = {}) =>
  computeTds({ commissionAmount, cumulativeBefore, tdsSoFar, thresholdCrossed: Number(cumulativeBefore) > 20_000, rate: { ...rate, ...change } }).tdsAmount;

describe("commission", () => {
  it("gives the worked figures, keeps three decimals of a percentage and rounds once at the end", () => {
    expect(computeCommission(terms, { ownDamage: "1500.00", thirdParty: "3200.00", netPremium: "4700.00" })).toBe("630.00");
    expect(computeCommission({ ...terms, basis: "net_premium", netPremiumPercent: "20" }, { ownDamage: "1500.00", thirdParty: "3200.00", netPremium: "4700.00" })).toBe("940.00");
    expect(computeCommission({ ...terms, ownDamagePercent: "12.375", thirdPartyPercent: "0", flatAmount: "50.00" }, { ownDamage: "1000.04", thirdParty: "0.00", netPremium: "1000.04" })).toBe("173.75");
    expect(computeCommission({ ...terms, ownDamagePercent: "0.5", thirdPartyPercent: "0.5" }, { ownDamage: "0.50", thirdParty: "0.50", netPremium: "1.00" })).toBe("0.01");
  });
});

describe("TDS", () => {
  it("takes nothing up to and exactly at the threshold", () => {
    expect([tds("5000.00", "0.00"), tds("5000.00", "15000.00")]).toEqual(["0.00", "0.00"]);
  });
  it("catches up on the year when an entry crosses it, less what was taken", () => {
    expect(tds("5000.00", "15000.01")).toBe("400.00");
    expect(tds("5000.00", "18000.00")).toBe("460.00");
    expect(tds("5000.00", "18000.00", "100.00")).toBe("360.00");
    expect(tds("5000.00", "18000.00", "999.00")).toBe("0.00");
  });
  it("takes the plain rate after that, or from the crossing where no catch-up applies, or without a threshold", () => {
    expect(tds("5000.00", "20000.01")).toBe("100.00");
    expect(tds("5000.00", "18000.00", "0.00", { catchUpOnCrossing: false })).toBe("100.00");
    expect(tds("5000.00", "0.00", "0.00", { thresholdAmount: null })).toBe("100.00");
    expect(tds("5000.00", "18000.00", "50.00", { thresholdAmount: "0.00" })).toBe("100.00");
  });
  it("catches up again when the entry that crossed was reversed and the year is still above", () => {
    expect(computeTds({ commissionAmount: "2000.00", cumulativeBefore: "24000.00", tdsSoFar: "200.00", thresholdCrossed: false, rate }).tdsAmount).toBe("320.00");
  });
  it("prefers a certificate while its limit lasts, and takes nothing from a negative amount", () => {
    const input = { commissionAmount: "5000.00", cumulativeBefore: "50000.00", tdsSoFar: "1000.00", thresholdCrossed: true, rate };
    expect(computeTds({ ...input, certificate: { ratePercent: "0.5", remainingLimit: "1.00" } })).toMatchObject({ tdsAmount: "25.00", usedCertificate: true });
    expect(computeTds({ ...input, certificate: { ratePercent: "0.5", remainingLimit: "0.00" } })).toMatchObject({ tdsAmount: "100.00", usedCertificate: false });
    expect(computeTds({ ...input, commissionAmount: "-10.00" })).toMatchObject({ tdsAmount: "0.00", baseAmount: "0.00" });
  });
});

describe("GST and payable", () => {
  const gst = (partnerStateCode: string, isGstRegistered = true) => computeGst({ commissionAmount: "1000.05", isGstRegistered, partnerStateCode, companyStateCode: "21", rates: { cgst: "9", sgst: "9", igst: "18" } });
  it("splits within the state, uses IGST across, and nothing when unregistered", () => {
    expect(gst("21")).toEqual({ cgst: "90.00", sgst: "90.00", igst: "0.00" });
    expect(gst("27")).toEqual({ cgst: "0.00", sgst: "0.00", igst: "180.01" });
    expect(gst("21", false)).toEqual({ cgst: "0.00", sgst: "0.00", igst: "0.00" });
  });
  it("adds up for any amounts", () => {
    for (let index = 0; index < 500; index += 1) {
      const paise = () => Math.floor(Math.random() * 1e7);
      const show = (value: number) => `${value < 0 ? "-" : ""}${String(Math.floor(Math.abs(value) / 100))}.${String(Math.abs(value) % 100).padStart(2, "0")}`;
      const [c, g, s, t] = [paise(), paise(), paise(), paise()] as [number, number, number, number];
      expect(computePayable(show(c), { cgst: show(g), sgst: show(s), igst: "0.00" }, show(t))).toBe(show(c + g + s - t));
    }
  });
});
