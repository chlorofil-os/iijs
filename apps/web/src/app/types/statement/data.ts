/**
 * WEB-07 desk (specs/19 "## WEB-07"): the `statement` card's data. A partner's statement for a period, as ids and the cached
 * totals the view last read: the server's statement stays the truth, the tile never waits for it. No name, mobile, KYC or bank
 * detail is ever held here (behaviour 6); `isStatementData` refuses any key it does not know, so none can be written in. Pure.
 */
import { isPlainObject } from "@chlorofil-os/core";

export const STATEMENT_TYPE = "statement";

export interface StatementPeriod {
  readonly from: string;
  readonly to: string;
}

/** The totals of the last read, as decimal strings, and when they were read (ISO time). */
export interface StatementCache {
  readonly commissionPayable: string;
  readonly tds: string;
  readonly gst: string;
  readonly fetchedAt: string;
}

/**
 * `partnerId` is empty until the view has read whose statement it is (the partner signed in); the period is empty until it was
 * first chosen, and the view then starts at this financial year *(confirm, OQ-84)*.
 */
export interface StatementData {
  readonly partnerId: string;
  readonly period: StatementPeriod;
  readonly cached?: StatementCache;
}

export const AMOUNT = /^-?\d{1,10}\.\d{2}$/;
export const DATE = /^\d{4}-\d{2}-\d{2}$/;

const only = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).every((key) => keys.includes(key));

function isPeriod(value: unknown): value is StatementPeriod {
  if (!isPlainObject(value) || !only(value, ["from", "to"])) return false;
  const { from, to } = value;
  if (from === "" && to === "") return true;
  return typeof from === "string" && typeof to === "string" && DATE.test(from) && DATE.test(to) && from <= to;
}

function isCache(value: unknown): value is StatementCache {
  if (!isPlainObject(value) || !only(value, ["commissionPayable", "tds", "gst", "fetchedAt"])) return false;
  const { commissionPayable, tds, gst, fetchedAt } = value;
  return [commissionPayable, tds, gst].every((amount) => typeof amount === "string" && AMOUNT.test(amount)) && typeof fetchedAt === "string" && !Number.isNaN(Date.parse(fetchedAt));
}

export function isStatementData(data: unknown): data is StatementData {
  if (!isPlainObject(data) || !only(data, ["partnerId", "period", "cached"])) return false;
  const { partnerId, period, cached } = data;
  return typeof partnerId === "string" && isPeriod(period) && (cached === undefined || (partnerId !== "" && isCache(cached)));
}

export const defaultStatementData = (): StatementData => ({ partnerId: "", period: { from: "", to: "" } });
