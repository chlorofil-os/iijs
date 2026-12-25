/**
 * AP-00 wiring of the AP-13 event notifications (doc 14 §5 rows with AP-13 as a handler): which event becomes which
 * message, to whom, with which facts. No database: the lookups and the job context are fakes; every id is a fixture.
 */
import { describe, expect, it } from "vitest";
import type { Users } from "../iam/users/index.js";
import type { Db } from "../platform/db/index.js";
import type { DomainEventName, EventOf } from "../platform/events/index.js";
import { SYSTEM_ACTOR } from "../platform/jobs/index.js";
import type { JobContext } from "../platform/jobs/index.js";
import { EMAIL_TEMPLATE_KINDS } from "../platform/notify/index.js";
import type { InAppChannel, InAppMessage, NotifyMessage } from "../platform/notify/index.js";
import { provisionKey, provisionedWorkspaceId } from "../workspace/directory/index.js";
import type { InAppInput } from "../workspace/engagement/index.js";
import { NOTIFIED_EVENTS, inAppKind, notificationLookups, registerEventNotifications, registerInAppChannel } from "./notifications.js";
import type { NotificationLookups } from "./notifications.js";

const PARTNER_ID = "7a1c2b3a-0f9e-4d8c-b7a6-123456789012";
const PARTNER_USER = "5d1c2b3a-0f9e-4d8c-b7a6-123456789012";
const POLICY_ID = "0193f000-0000-7000-8000-000000000001";
const ENTRY_ID = "0193f000-0000-7000-8000-000000000002";
const BATCH_ID = "0193f000-0000-7000-8000-000000000003";
const FINANCE = ["0193f000-0000-7000-8000-0000000000f1", "0193f000-0000-7000-8000-0000000000f2"];
const STAFF_USER = "0193f000-0000-7000-8000-0000000000e1";

const TRX = { fake: "trx" } as unknown as Db;

const context: JobContext = {
  jobId: "job-1",
  queue: "events.test",
  retryCount: 0,
  signal: new AbortController().signal,
  actor: SYSTEM_ACTOR,
  withTransaction: async (fn) => fn(TRX),
  logger: { info: () => undefined, warn: () => undefined, error: () => undefined, child: () => context.logger },
};

type Handler = (event: never, ctx: JobContext) => Promise<NotifyMessage[]>;

function registered(overrides: Partial<NotificationLookups> = {}): Map<DomainEventName, Handler> {
  const lookups: NotificationLookups = {
    partnerUser: async (_trx, partnerId) => (partnerId === PARTNER_ID ? PARTNER_USER : "unknown"),
    policyNumber: async (_trx, policyId) => (policyId === POLICY_ID ? "OG-26-1801-0001" : undefined),
    bookedBy: async () => STAFF_USER,
    payout: async () => ({ reference: "INV/2026-27/0007", amount: "12500.50" }),
    entryPolicy: async () => POLICY_ID,
    financeUsers: async () => FINANCE,
    ...overrides,
  };
  const handlers = new Map<DomainEventName, Handler>();
  registerEventNotifications({ onEvent: (name, toMessages) => void handlers.set(name, toMessages as unknown as Handler) }, lookups);
  return handlers;
}

async function messagesOf<N extends DomainEventName>(event: EventOf<N>, overrides: Partial<NotificationLookups> = {}): Promise<NotifyMessage[]> {
  const handler = registered(overrides).get(event.name as N);
  if (handler === undefined) throw new Error(`no handler for ${event.name}`);
  return handler(event as never, context);
}

describe("registerEventNotifications", () => {
  it("registers the doc 14 §5 events AP-13 handles, and no others", () => {
    expect([...registered().keys()].sort()).toEqual([...NOTIFIED_EVENTS].sort());
    expect(NOTIFIED_EVENTS).not.toContain("PartnerCreated");
    expect(NOTIFIED_EVENTS).not.toContain("PayoutReversed");
  });

  it("PartnerKycVerified tells the partner only once every gate is met", async () => {
    expect(await messagesOf({ name: "PartnerKycVerified", partnerId: PARTNER_ID, gates: { pan_verified: true, authority_to_solicit: true } })).toEqual([
      { userId: PARTNER_USER, kind: "partner_kyc_verified" },
    ]);
    expect(await messagesOf({ name: "PartnerKycVerified", partnerId: PARTNER_ID, gates: { pan_verified: true, authority_to_solicit: false } })).toEqual([]);
  });

  it("PartnerKycVerified tells the partner which proof is no longer verified when a gate is lost", async () => {
    expect(await messagesOf({ name: "PartnerKycVerified", partnerId: PARTNER_ID, gates: { pan: true, bank: false, authority_to_solicit: false }, lost: ["bank", "authority_to_solicit"] })).toEqual([
      { userId: PARTNER_USER, kind: "partner_kyc_withdrawn", vars: { proofs: "bank account, licence" } },
    ]);
  });

  it("PartnerStatusChanged tells the partner the new status", async () => {
    expect(await messagesOf({ name: "PartnerStatusChanged", partnerId: PARTNER_ID, from: "active", to: "suspended" })).toEqual([
      { userId: PARTNER_USER, kind: "partner_status_changed", vars: { status: "suspended" } },
    ]);
  });

  it("PolicyBooked tells the partner the insurer's policy number, else the policy id", async () => {
    expect(await messagesOf({ name: "PolicyBooked", policyId: POLICY_ID, partnerId: PARTNER_ID })).toEqual([
      { userId: PARTNER_USER, kind: "policy_booked", vars: { policy_reference: "OG-26-1801-0001" } },
    ]);
    expect(await messagesOf({ name: "PolicyBooked", policyId: POLICY_ID, partnerId: PARTNER_ID }, { policyNumber: async () => undefined })).toEqual([
      { userId: PARTNER_USER, kind: "policy_booked", vars: { policy_reference: POLICY_ID } },
    ]);
  });

  it("PolicyBooked tells nobody when the partner's own login booked the policy", async () => {
    expect(await messagesOf({ name: "PolicyBooked", policyId: POLICY_ID, partnerId: PARTNER_ID }, { bookedBy: async () => PARTNER_USER })).toEqual([]);
  });

  it("CommissionComputed alerts every active finance user of a no_rule entry, and nobody of another kind", async () => {
    expect(await messagesOf({ name: "CommissionComputed", entryId: ENTRY_ID, partnerId: PARTNER_ID, kind: "no_rule" })).toEqual(
      FINANCE.map((userId) => ({ userId, kind: "commission_no_rule", vars: { policy_reference: "OG-26-1801-0001" } })),
    );
    expect(await messagesOf({ name: "CommissionComputed", entryId: ENTRY_ID, partnerId: PARTNER_ID, kind: "no_rule" }, { entryPolicy: async () => null })).toEqual(
      FINANCE.map((userId) => ({ userId, kind: "commission_no_rule", vars: { policy_reference: ENTRY_ID } })),
    );
    for (const kind of ["accrual", "reversal", "adjustment"] as const) {
      expect(await messagesOf({ name: "CommissionComputed", entryId: ENTRY_ID, partnerId: PARTNER_ID, kind })).toEqual([]);
    }
  });

  it("PayoutPaid tells the partner the batch reference and the paid amount", async () => {
    expect(await messagesOf({ name: "PayoutPaid", batchId: BATCH_ID, partnerId: PARTNER_ID })).toEqual([
      { userId: PARTNER_USER, kind: "payout_paid", vars: { batch_reference: "INV/2026-27/0007", amount: "12500.50" } },
    ]);
  });
});

describe("notificationLookups", () => {
  it("pages through the active finance users", async () => {
    const all = Array.from({ length: 205 }, (_, index) => `0193f000-0000-7000-8000-${String(1000 - index).padStart(12, "0")}`);
    const queries: Array<Record<string, unknown>> = [];
    const users = {
      listUsers: async (_trx: Db, query: { role?: string; status?: string; after?: string; limit: number }) => {
        queries.push(query);
        const start = query.after === undefined ? 0 : all.indexOf(query.after) + 1;
        return all.slice(start, start + query.limit).map((userId) => ({ userId }));
      },
    } as unknown as Users;
    const lookups = notificationLookups({ users } as unknown as Parameters<typeof notificationLookups>[0]);
    expect(await lookups.financeUsers(TRX)).toEqual(all);
    expect(queries.every((query) => query["role"] === "finance" && query["status"] === "active")).toBe(true);
    expect(queries).toHaveLength(3);
  });

  it("reads a batch's invoice number as its reference, else the batch id, and the paid amount, else the payable", async () => {
    const batch = (fields: Record<string, unknown>) =>
      notificationLookups({ payouts: { getBatch: async () => ({ batch_id: BATCH_ID, ...fields }) } } as unknown as Parameters<typeof notificationLookups>[0]);
    expect(await batch({ invoice_number: "INV/2026-27/0007", paid_amount: "12500.50", total_payable_amount: "12600.00" }).payout(TRX, BATCH_ID)).toEqual({
      reference: "INV/2026-27/0007",
      amount: "12500.50",
    });
    expect(await batch({ invoice_number: null, paid_amount: null, total_payable_amount: "12600.00" }).payout(TRX, BATCH_ID)).toEqual({
      reference: BATCH_ID,
      amount: "12600.00",
    });
  });
});

describe("registerInAppChannel", () => {
  const message: InAppMessage = {
    userId: PARTNER_USER,
    kind: "payout_paid",
    level: "success",
    text: "Your payout INV/2026-27/0007 of Rs. 12500.50 has been paid.",
    jobId: "4f1c2b3a-0f9e-4d8c-b7a6-123456789012",
    queuedAt: "2026-12-24T05:30:00.000Z",
  };

  function registeredChannel(): { channel: InAppChannel; handed: Array<{ trx: Db; input: InAppInput }> } {
    const handed: Array<{ trx: Db; input: InAppInput }> = [];
    const channels: InAppChannel[] = [];
    registerInAppChannel({ registerInApp: (registered) => void channels.push(registered) }, async (trx, input) => {
      handed.push({ trx, input });
      return "delivered";
    });
    const [channel] = channels;
    if (channel === undefined || channels.length !== 1) throw new Error("expected one in-app channel");
    return { channel, handed };
  }

  it("places a queued notification in the recipient's own book, under its contract kind, once per notify.deliver job", async () => {
    const { channel, handed } = registeredChannel();
    await channel(TRX, message);
    expect(handed).toEqual([
      {
        trx: TRX,
        input: {
          workspaceId: provisionedWorkspaceId(provisionKey("book", PARTNER_USER)),
          userId: PARTNER_USER,
          kind: "payout-paid",
          level: "success",
          text: message.text,
          sourceKey: `notify.deliver:${message.jobId}`,
          at: "2026-12-24T05:30:00.000Z",
        },
      },
    ]);
  });

  it("hands a retried job's message over as the same source", async () => {
    const { channel, handed } = registeredChannel();
    await channel(TRX, message);
    await channel(TRX, { ...message });
    expect(handed[1]?.input).toEqual(handed[0]?.input);
  });

  it("names every template kind as a contract NotificationKind", () => {
    for (const kind of EMAIL_TEMPLATE_KINDS) expect(inAppKind(kind)).toMatch(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/);
    expect(inAppKind("partner_kyc_verified")).toBe("partner-kyc-verified");
  });
});
