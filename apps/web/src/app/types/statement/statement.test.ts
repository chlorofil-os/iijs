// WEB-07 desk tests (specs/19 "## WEB-07" Tests): the `statement` card holds ids and cached totals only, so no personal data
// reaches the persisted card JSON; its summary is pure and reads the cache alone; `refresh` is a pure setData that never
// changes whose statement the card is.
import { describe, expect, it } from "vitest";
import { formatAmount, formatDate } from "../../locale";
import { t } from "../../strings";
import { refreshStatement, type StatementRead, statementActions } from "./actions";
import { defaultStatementData, isStatementData, type StatementData } from "./data";
import { describeStatement, summarizeStatement } from "./summarize";

const READ: StatementRead = { partnerId: "partner-1", from: "2026-04-01", to: "2026-12-25", commissionPayable: "12500.00", tds: "625.00", gst: "2250.00", fetchedAt: "2026-12-25T10:00:00.000Z" };
const HELD: StatementData = { partnerId: "partner-1", period: { from: "2026-04-01", to: "2026-12-25" }, cached: { commissionPayable: "12500.00", tds: "625.00", gst: "2250.00", fetchedAt: "2026-12-25T10:00:00.000Z" } };

describe("statement data", () => {
  it("starts with no partner and no period, and is valid so", () => {
    expect(defaultStatementData()).toEqual({ partnerId: "", period: { from: "", to: "" } });
    expect(isStatementData(defaultStatementData())).toBe(true);
    expect(isStatementData(HELD)).toBe(true);
  });

  it("refuses any key it does not know, so no name, mobile, KYC or bank detail can be stored in it", () => {
    expect(isStatementData({ ...HELD, partnerName: "A Partner" })).toBe(false);
    expect(isStatementData({ ...HELD, period: { ...HELD.period, mobile: "9000000000" } })).toBe(false);
    expect(isStatementData({ ...HELD, cached: { ...HELD.cached, bankAccount: "000111222333" } })).toBe(false);
  });

  it("refuses amounts that are not decimal strings, a period that runs backwards and a cache without a partner", () => {
    expect(isStatementData({ ...HELD, cached: { ...HELD.cached, tds: 625 } })).toBe(false);
    expect(isStatementData({ ...HELD, cached: { ...HELD.cached, gst: "2250.5" } })).toBe(false);
    expect(isStatementData({ ...HELD, period: { from: "2026-12-25", to: "2026-04-01" } })).toBe(false);
    expect(isStatementData({ ...HELD, period: { from: "2026-04-01", to: "" } })).toBe(false);
    expect(isStatementData({ ...HELD, partnerId: "" })).toBe(false);
    expect(isStatementData(null)).toBe(false);
  });
});

describe("summarizeStatement", () => {
  it("shows the cached totals for the period, and nothing else", () => {
    const summary = summarizeStatement(HELD);
    expect(summary).toEqual({
      text: `${formatDate("2026-04-01")} – ${formatDate("2026-12-25")}`,
      metrics: [
        { label: t("commission.payable"), value: formatAmount("12500.00") },
        { label: t("commission.tds"), value: formatAmount("625.00") },
        { label: t("commission.gst"), value: formatAmount("2250.00") },
      ],
      facts: { "period.from": "2026-04-01", "period.to": "2026-12-25", "statement.payable": "12500.00", "statement.tds": "625.00", "statement.gst": "2250.00" },
    });
    expect(JSON.stringify(summary)).not.toContain("partner-1");
  });

  it("is pure: the same data gives the same summary, and the data is not changed", () => {
    const frozen = Object.freeze({ ...HELD, period: Object.freeze({ ...HELD.period }) });
    expect(summarizeStatement(frozen)).toEqual(summarizeStatement(frozen));
    expect(frozen).toEqual(HELD);
  });

  it("says a card not read yet is this financial year, with no figures", () => {
    expect(summarizeStatement(defaultStatementData())).toEqual({ text: `${t("statement.thisFy")} · ${t("statement.notRead")}` });
    expect(describeStatement(defaultStatementData())).toBe("Commission statement for this financial year, not read yet.");
    expect(describeStatement(HELD)).toContain("payable 12500.00, TDS 625.00, GST 2250.00");
  });
});

describe("refresh", () => {
  it("stores the period and totals read, for the partner the card is for or the first partner read", () => {
    expect(refreshStatement(defaultStatementData(), READ)).toEqual({ data: HELD, result: { ok: true } });
    const next = refreshStatement(HELD, { ...READ, from: "2026-11-01", to: "2026-11-30", commissionPayable: "900.00" });
    expect(next.result).toEqual({ ok: true });
    expect(next.data).toEqual({ partnerId: "partner-1", period: { from: "2026-11-01", to: "2026-11-30" }, cached: { ...HELD.cached, commissionPayable: "900.00" } });
    expect(isStatementData(next.data)).toBe(true);
  });

  it("never changes whose statement the card is, and keeps the last cache on a refused read", () => {
    const other = refreshStatement(HELD, { ...READ, partnerId: "partner-2" });
    expect(other).toEqual({ data: HELD, result: { ok: false, reason: "other_partner" } });
    expect(other.data).toBe(HELD);
    expect(refreshStatement(HELD, { ...READ, tds: "6.5" })).toEqual({ data: HELD, result: { ok: false, reason: "invalid" } });
    expect(refreshStatement(defaultStatementData(), { ...READ, partnerId: "" }).result).toEqual({ ok: false, reason: "invalid" });
  });

  it("is the card action, which makes no request and refuses arguments outside its schema", () => {
    const action = statementActions["refresh"];
    if (action === undefined) throw new Error("no refresh action");
    expect(action.run(defaultStatementData(), READ)).toEqual({ data: HELD, result: { ok: true } });
    expect(() => action.run(defaultStatementData(), { ...READ, partnerName: "A Partner" } as never)).toThrow();
    // What is persisted is the ids and the totals.
    expect(Object.keys(action.run(defaultStatementData(), READ).data).sort()).toEqual(["cached", "partnerId", "period"]);
  });
});
