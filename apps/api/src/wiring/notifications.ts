/**
 * AP-00 wiring: the domain events of doc 14 §5 that AP-13 handles, turned into notifications. AP-13 only delivers; the
 * recipient and the facts of each message are read here through the public interfaces of the units that own them
 * (PRT-01, POL-02, COM-04, COM-05, IAM-01), never from their tables. Called once, before `jobs.start()`.
 *
 * Rows of doc 14 §5 with AP-13 as a handler (the (confirm) points are collected in doc 11 OQ-73):
 *  - `PartnerCreated` (send the invite): PRT-01 sends the invite itself through IAM-05 when the partner is created, so
 *    no second message is sent here. (confirm)
 *  - `PartnerKycVerified`: the partner, once every KYC gate is met, and when a gate is lost (`lost`: a changed detail
 *    withdrew its verification, or the licence lapsed; doc 11 OQ-83). (confirm)
 *  - `PartnerStatusChanged`: the partner, on every change of status. (confirm)
 *  - `PolicyBooked`: the partner of the policy, unless the partner's own login booked it (doc 11 OQ-75). (confirm)
 *  - `CommissionComputed`: the `no_rule` alert to every active finance user.
 *  - `PayoutPaid`: the partner of the batch.
 *  - `PayoutReversed`: not in the AP-16 catalogue and published by no unit (COM-05 never sets `reversed`), so nothing is
 *    registered for it. (confirm)
 *
 * The in-app channel of AP-13 (doc 14 §6 `InAppChannel`) is WS-05's inbox: `registerInAppChannel` places each queued
 * notification in the recipient's own book (WS-07 provisions one per user), under a contract kind made of the
 * template kind with hyphens (`payout_paid` → `payout-paid`), once per `notify.deliver` job (doc 11 OQ-75).
 */
import type { Booking } from "../policies/booking/index.js";
import type { Entries } from "../commission/entries/index.js";
import type { Payouts } from "../commission/payouts/index.js";
import type { Users } from "../iam/users/index.js";
import type { Partners } from "../partners/partners/index.js";
import type { Db } from "../platform/db/index.js";
import type { DomainEventName } from "../platform/events/index.js";
import type { EmailTemplateKind, InAppMessage, Notify, NotifyMessage } from "../platform/notify/index.js";
import { provisionKey, provisionedWorkspaceId } from "../workspace/directory/index.js";
import type { InAppInput, InAppOutcome } from "../workspace/engagement/index.js";

/** What the messages need, read in the worker as `system`. */
export interface NotificationLookups {
  /** The user id of a partner's login. */
  partnerUser(trx: Db, partnerId: string): Promise<string>;
  /** The insurer's policy number of a policy, if known. */
  policyNumber(trx: Db, policyId: string): Promise<string | undefined>;
  /** The user who booked a policy. */
  bookedBy(trx: Db, policyId: string): Promise<string>;
  /** The reference and the paid amount of a payout batch, decimal string. */
  payout(trx: Db, batchId: string): Promise<{ reference: string; amount: string }>;
  /** The policy of a commission entry, null for an adjustment. */
  entryPolicy(trx: Db, entryId: string): Promise<string | null>;
  /** The user ids of the active finance users. */
  financeUsers(trx: Db): Promise<string[]>;
}

/** The events registered by `registerEventNotifications`. */
export const NOTIFIED_EVENTS = ["PartnerKycVerified", "PartnerStatusChanged", "PolicyBooked", "CommissionComputed", "PayoutPaid"] as const satisfies readonly DomainEventName[];

const PAGE = 100;

/** What a lost KYC gate is called in the message to the partner. */
const PROOF_NAMES: Readonly<Record<string, string>> = { pan: "PAN", bank: "bank account", authority_to_solicit: "licence" };

/** The lookups over the units' public interfaces. */
export function notificationLookups(units: { partners: Partners; booking: Booking; entries: Entries; payouts: Payouts; users: Users }): NotificationLookups {
  const { partners, booking, entries, payouts, users } = units;
  return {
    partnerUser: async (trx, partnerId) => (await partners.getPartner(trx, partnerId)).userId,
    policyNumber: async (trx, policyId) => (await booking.numbersOf(trx, [policyId])).get(policyId),
    bookedBy: (trx, policyId) => booking.bookedBy(trx, policyId),
    async payout(trx, batchId) {
      const batch = await payouts.getBatch(trx, batchId);
      // A batch has no reference of its own: the invoice number from approval, else the batch id. (confirm)
      return { reference: batch.invoice_number ?? batch.batch_id, amount: String(batch.paid_amount ?? batch.total_payable_amount) };
    },
    entryPolicy: async (trx, entryId) => (await entries.getEntry(trx, entryId)).policy_id,
    async financeUsers(trx) {
      const ids: string[] = [];
      let after: string | undefined;
      for (;;) {
        const page = await users.listUsers(trx, { role: "finance", status: "active", limit: PAGE, ...(after === undefined ? {} : { after }) });
        ids.push(...page.map((user) => user.userId));
        if (page.length < PAGE) return ids;
        after = page[page.length - 1]?.userId;
      }
    },
  };
}

export function registerEventNotifications(notify: Pick<Notify, "onEvent">, lookups: NotificationLookups): void {
  notify.onEvent("PartnerKycVerified", (event, ctx) =>
    ctx.withTransaction<NotifyMessage[]>(async (trx) => {
      const userId = await lookups.partnerUser(trx, event.partnerId);
      if (event.lost !== undefined) return [{ userId, kind: "partner_kyc_withdrawn", vars: { proofs: event.lost.map((gate) => PROOF_NAMES[gate] ?? gate).join(", ") } }];
      if (!Object.values(event.gates).every(Boolean)) return [];
      return [{ userId, kind: "partner_kyc_verified" }];
    }),
  );

  notify.onEvent("PartnerStatusChanged", (event, ctx) =>
    ctx.withTransaction<NotifyMessage[]>(async (trx) => [{ userId: await lookups.partnerUser(trx, event.partnerId), kind: "partner_status_changed", vars: { status: event.to } }]),
  );

  notify.onEvent("PolicyBooked", (event, ctx) =>
    ctx.withTransaction<NotifyMessage[]>(async (trx) => {
      const userId = await lookups.partnerUser(trx, event.partnerId);
      // A partner who booked the policy themselves is not told what they just did.
      if ((await lookups.bookedBy(trx, event.policyId)) === userId) return [];
      return [{ userId, kind: "policy_booked", vars: { policy_reference: (await lookups.policyNumber(trx, event.policyId)) ?? event.policyId } }];
    }),
  );

  notify.onEvent("CommissionComputed", (event, ctx) =>
    ctx.withTransaction<NotifyMessage[]>(async (trx) => {
      if (event.kind !== "no_rule") return [];
      const policyId = await lookups.entryPolicy(trx, event.entryId);
      const reference = policyId === null ? event.entryId : ((await lookups.policyNumber(trx, policyId)) ?? policyId);
      return (await lookups.financeUsers(trx)).map((userId): NotifyMessage => ({ userId, kind: "commission_no_rule", vars: { policy_reference: reference } }));
    }),
  );

  notify.onEvent("PayoutPaid", (event, ctx) =>
    ctx.withTransaction<NotifyMessage[]>(async (trx) => {
      const { reference, amount } = await lookups.payout(trx, event.batchId);
      return [{ userId: await lookups.partnerUser(trx, event.partnerId), kind: "payout_paid", vars: { batch_reference: reference, amount } }];
    }),
  );
}

/** The contract NotificationKind of a template kind (lower case, hyphens): `payout_paid` → `payout-paid`. */
export function inAppKind(kind: EmailTemplateKind): string {
  return kind.replaceAll("_", "-");
}

/** The in-app notification of a queued one: in the recipient's own book, once per `notify.deliver` job. */
export function inAppInputOf(message: InAppMessage): InAppInput {
  return {
    workspaceId: provisionedWorkspaceId(provisionKey("book", message.userId)),
    userId: message.userId,
    kind: inAppKind(message.kind),
    level: message.level,
    text: message.text,
    sourceKey: `notify.deliver:${message.jobId}`,
    at: message.queuedAt,
  };
}

/**
 * Registers WS-05's inbox as the in-app channel of AP-13 (port `InAppChannel`, doc 14 §6). A user without a book yet,
 * or whose book is archived, gets nothing and the job goes on to the email or SMS. Called once, in both roles.
 */
export function registerInAppChannel(notify: Pick<Notify, "registerInApp">, deliver: (trx: Db, input: InAppInput) => Promise<InAppOutcome>): void {
  notify.registerInApp(async (trx, message) => {
    await deliver(trx, inAppInputOf(message));
  });
}
