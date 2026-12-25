/**
 * WEB-07 desk: the `statement` card's one action, `refresh`: it stores the totals the full view has read, and makes no request
 * (behaviour 2). A card never changes whose statement it is: a read for another partner is refused. Pure.
 */
import { cardAction, type CardActionDef, type JsonValue, MUTATING } from "@chlorofil-os/core";
import { AMOUNT, DATE, type StatementData } from "./data";

export type StatementRead = Readonly<{ partnerId: string; from: string; to: string; commissionPayable: string; tds: string; gst: string; fetchedAt: string }>;

export type RefreshOutcome = { readonly data: StatementData; readonly result: { readonly ok: true } | { readonly ok: false; readonly reason: "other_partner" | "invalid" } };

/** `data` with what was read; the same `data` when the read is refused. */
export function refreshStatement(data: StatementData, read: StatementRead): RefreshOutcome {
  if (data.partnerId !== "" && data.partnerId !== read.partnerId) return { data, result: { ok: false, reason: "other_partner" } };
  const valid = read.partnerId !== "" && DATE.test(read.from) && DATE.test(read.to) && read.from <= read.to && !Number.isNaN(Date.parse(read.fetchedAt))
    && [read.commissionPayable, read.tds, read.gst].every((amount) => AMOUNT.test(amount));
  if (!valid) return { data, result: { ok: false, reason: "invalid" } };
  const { partnerId, from, to, commissionPayable, tds, gst, fetchedAt } = read;
  return { data: { partnerId, period: { from, to }, cached: { commissionPayable, tds, gst, fetchedAt } }, result: { ok: true } };
}

const text = { type: "string" } as const;
const REFRESH = {
  type: "object",
  properties: { partnerId: text, from: text, to: text, commissionPayable: text, tds: text, gst: text, fetchedAt: text },
  required: ["partnerId", "from", "to", "commissionPayable", "tds", "gst", "fetchedAt"],
  additionalProperties: false,
} as const;

export const statementActions: Readonly<Record<string, CardActionDef<StatementData>>> = {
  refresh: cardAction<StatementData, typeof REFRESH>({
    title: "Refresh statement",
    description: "Stores the period and the totals (commission payable, TDS, GST) read from the server, and when; makes no request.",
    inputSchema: REFRESH,
    annotations: MUTATING,
    run(data, read) {
      const { data: next, result } = refreshStatement(data, read);
      return { data: next, result: result as JsonValue };
    },
  }),
};
