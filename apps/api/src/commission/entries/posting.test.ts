/**
 * COM-04 cut and pay (specs/18 "## COM-04" rule 2, doc 04 §3.5 and §6, OQ-21, OQ-40): what a cut-and-pay entry leaves the
 * partner owing, and the state of what is owed, without a database. A partner who cuts and pays keeps the commission and its
 * GST of the policy out of the premium once; the ledger says what the partner earns. The difference is recovered.
 */
import { describe, expect, it } from "vitest";
import { outstandingOf, recoverableOf, recoverableState, recoveryEntryOf } from "./posting.js";

const accrual = (commission: string, gst: string, tds: string, payable: string, settlement: "payout" | "cut_and_pay" = "cut_and_pay") =>
  ({ entry_kind: "accrual", settlement_method: settlement, commission_amount: commission, cgst_amount: gst, sgst_amount: "0.00", igst_amount: "0.00", tds_amount: tds, payable_amount: payable }) as const;
const neg = (value: string) => (value === "0.00" ? value : value.startsWith("-") ? value.slice(1) : `-${value}`);
const reversal = (of: ReturnType<typeof accrual>) => ({ ...of, entry_kind: "reversal", commission_amount: neg(of.commission_amount), cgst_amount: neg(of.cgst_amount),
  tds_amount: neg(of.tds_amount), payable_amount: neg(of.payable_amount) }) as const;

describe("what a cut-and-pay entry leaves owing", () => {
  it("is the TDS of the accrual the partner kept the commission of: the tax is deposited but was never deducted", () => {
    expect(recoverableOf(accrual("630.00", "0.00", "12.60", "617.40"), true)).toEqual({ kind: "unpaid_tds", amount: "12.60" });
  });

  it("is the TDS alone for a registered partner too, who kept the GST with the commission", () => {
    expect(recoverableOf(accrual("1500.00", "270.00", "30.00", "1740.00"), true)).toEqual({ kind: "unpaid_tds", amount: "30.00" });
  });

  it("is nothing below the threshold, for a payout entry, or for an entry without commission", () => {
    expect(recoverableOf(accrual("630.00", "0.00", "0.00", "630.00"), true)).toBeUndefined();
    expect(recoverableOf(accrual("630.00", "0.00", "12.60", "617.40", "payout"), true)).toBeUndefined();
    expect(recoverableOf(accrual("0.00", "0.00", "0.00", "0.00"), true)).toBeUndefined();
    expect(recoverableOf({ ...accrual("0.00", "0.00", "0.00", "0.00"), entry_kind: "no_rule" }, true)).toBeUndefined();
  });

  it("is, on a reversal, what the ledger no longer owes: with the TDS owed before, exactly what the partner kept", () => {
    const booked = accrual("630.00", "0.00", "12.60", "617.40");
    const back = recoverableOf(reversal(booked), false);
    expect(back).toEqual({ kind: "clawback", amount: "617.40" });
    expect(outstandingOf([{ amount: "12.60", state: "unbatched" }, { amount: back?.amount ?? "", state: "unbatched" }])).toBe("630.00");
  });

  it("is, on a reversal for a registered partner, the commission and GST kept less the TDS given back", () => {
    const booked = accrual("1500.00", "270.00", "30.00", "1740.00");
    expect(recoverableOf(reversal(booked), false)).toEqual({ kind: "clawback", amount: "1740.00" });
  });

  it("is negative for a later accrual of the same policy: the partner kept the money once, so the new commission is owed to the partner", () => {
    const booked = accrual("630.00", "0.00", "12.60", "617.40");
    const again = accrual("730.00", "0.00", "14.60", "715.40");
    const owed = [recoverableOf(booked, true), recoverableOf(reversal(booked), false), recoverableOf(again, false)];
    expect(owed).toEqual([{ kind: "unpaid_tds", amount: "12.60" }, { kind: "clawback", amount: "617.40" }, { kind: "repriced", amount: "-715.40" }]);
    expect(outstandingOf(owed.map((row) => ({ amount: row?.amount ?? "0.00", state: "receivable" as const })))).toBe("-85.40");
  });
});

describe("what a catch-up entry leaves owing", () => {
  // 19,900.00 of commission so far without TDS; 200.00 more crosses a 20,000.00 threshold at 2 %, so the entry carries 402.00 of TDS.
  const caught = accrual("200.00", "0.00", "402.00", "-202.00");

  it("is the TDS the partner kept back, more than the commission it kept", () => {
    expect(recoverableOf(caught, true)).toEqual({ kind: "unpaid_tds", amount: "402.00" });
  });

  it("is, on its reversal, owed to the partner: the ledger gives back more TDS than the commission it takes back", () => {
    const back = recoverableOf(reversal(caught), false);
    expect(back).toEqual({ kind: "clawback", amount: "-202.00" });
    expect(outstandingOf([{ amount: "402.00", state: "unbatched" }, { amount: back?.amount ?? "", state: "unbatched" }])).toBe("200.00");
  });

  it("is owed by the partner when the policy is priced again into a negative payable", () => {
    expect(recoverableOf(accrual("150.00", "0.00", "352.00", "-202.00"), false)).toEqual({ kind: "repriced", amount: "202.00" });
  });
});

describe("the offset entry", () => {
  it("takes the amount owed off the next payout in its payable alone: no commission and no tax of its own", () => {
    expect(recoveryEntryOf("12.60")).toEqual({ commission_amount: "0.00", cgst_amount: "0.00", sgst_amount: "0.00", igst_amount: "0.00", gst_rate_percent: "0", tds_rate_percent: "0", tds_base_amount: "0.00",
      tds_amount: "0.00", tds_cumulative_before_amount: "0.00", payable_amount: "-12.60" });
  });

  it("pays a negative amount owed with the next payout", () => {
    expect(recoveryEntryOf("-85.40")).toMatchObject({ commission_amount: "0.00", payable_amount: "85.40" });
  });
});

describe("the state of what is owed", () => {
  it("stays a receivable of the partner when the setting says so, whatever the payouts do", () => {
    for (const status of [null, "draft", "approved", "paid", "reconciled"] as const) expect(recoverableState("receivable", status)).toBe("receivable");
  });

  it("is settled once finance records the receivable paid outside the payouts, and an offset is never settled that way", () => {
    expect(recoverableState("receivable", null, true)).toBe("settled");
    expect(recoverableState("offset", null, true)).toBe("unbatched");
  });

  it("follows the payout that offsets it", () => {
    expect([null, "draft", "approved", "failed", "paid", "reconciled", "reversed"].map((status) => recoverableState("offset", status as never)))
      .toEqual(["unbatched", "in_batch", "in_batch", "in_batch", "recovered", "recovered", "recovered"]);
  });

  it("counts as outstanding everything not yet recovered, receivables included", () => {
    expect(outstandingOf([])).toBe("0.00");
    expect(outstandingOf([{ amount: "12.60", state: "recovered" }, { amount: "617.40", state: "in_batch" }, { amount: "20.00", state: "receivable" }, { amount: "-5.00", state: "unbatched" }])).toBe("632.40");
    expect(outstandingOf([{ amount: "20.00", state: "settled" }, { amount: "30.00", state: "receivable" }])).toBe("30.00");
  });
});
