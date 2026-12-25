// AP-16 events, the catalogue (specs/16 "## AP-16" behaviour 2; doc 14 §5). One Zod schema per
// event: the TypeScript type is derived from it, and the same schema validates the payload when
// it is published and again when a worker picks it up.
//
// Payloads carry ids and non-PII facts only (behaviour 3). The fields are those the publishing
// units name in docs 16 to 19 (`PolicyBooked {policyId, partnerId}`, …). Where a unit names no
// payload the smallest one its handlers need is used and marked (confirm).
import { z } from "zod";

const id = z.uuid();
/** A calendar date, `YYYY-MM-DD` (IST business date). */
const date = z.iso.date();
/** Money crosses every boundary as a decimal string, never a float (doc 05 §0). */
const amount = z.string().regex(/^-?\d{1,10}(\.\d{1,2})?$/);
const checksum = z.string().min(1);
const code = z.string().min(1).max(100);

/** Partner statuses of `partners.partners.status` (0006_partners_kyc.sql). */
const partnerStatus = z.enum(["draft", "pending_kyc", "rejected", "active", "inactive", "suspended", "terminated"]);

export const EVENT_SCHEMAS = {
  /** PRT-01 → WS-07, AP-13. */
  PartnerCreated: z.object({ name: z.literal("PartnerCreated"), partnerId: id, userId: id }),
  /**
   * PRT-02 → PRT-01, AP-13. `gates`: each configured KYC gate and whether it is met.
   * (confirm: the specs say "the set of true gates" without a type; gate name → met)
   * `lost`: the gates that were met before and are not now (a changed detail, a lapsed licence; doc 11 OQ-83).
   */
  PartnerKycVerified: z.object({
    name: z.literal("PartnerKycVerified"),
    partnerId: id,
    gates: z.record(z.string().regex(/^[a-z0-9_]+$/), z.boolean()),
    lost: z.array(z.string().regex(/^[a-z0-9_]+$/)).min(1).optional(),
  }),
  /** PRT-01 → IAM-04, AP-13. */
  PartnerStatusChanged: z.object({ name: z.literal("PartnerStatusChanged"), partnerId: id, from: partnerStatus, to: partnerStatus }),
  /** POL-02 → COM-04, POL-05, AP-13. */
  PolicyBooked: z.object({ name: z.literal("PolicyBooked"), policyId: id, partnerId: id }),
  /** POL-02 → COM-04. `changedFields`: names of the commission inputs that changed, never values. */
  PolicyEdited: z.object({ name: z.literal("PolicyEdited"), policyId: id, changedFields: z.array(z.string().regex(/^[a-z0-9_]+$/)).min(1) }),
  /** POL-02 → COM-04, POL-05. */
  PolicyCancelled: z.object({ name: z.literal("PolicyCancelled"), policyId: id, cancelledOn: date }),
  /** COM-04 → RPT-01, AP-13. `kind` is the `commission.entries.entry_kind`. */
  CommissionComputed: z.object({
    name: z.literal("CommissionComputed"),
    entryId: id,
    partnerId: id,
    kind: z.enum(["accrual", "no_rule", "reversal", "adjustment"]),
  }),
  /** COM-02 → no handler (audit only). */
  CommissionRuleChanged: z.object({ name: z.literal("CommissionRuleChanged"), ruleId: id, seriesId: id }),
  /** COM-05 → COM-06. */
  PayoutBatchApproved: z.object({ name: z.literal("PayoutBatchApproved"), batchId: id }),
  /** COM-05 → AP-13, COM-06. */
  PayoutPaid: z.object({ name: z.literal("PayoutPaid"), batchId: id, partnerId: id }),
  /**
   * COM-05 → COM-04, AP-13. Payload of doc 18 COM-05 behaviour 9 (`{batchId, partnerId, amount}`):
   * `amount` is the reversed `total_payable_amount`, a fact about the batch, not PII.
   */
  PayoutReversed: z.object({ name: z.literal("PayoutReversed"), batchId: id, partnerId: id, amount }),
  /** QUO-02 → QUO-03. */
  QuoteSaved: z.object({ name: z.literal("QuoteSaved"), quoteId: id, ownerUserId: id }),
  /** TAR-01 → TAR-04. */
  RateCardPublished: z.object({ name: z.literal("RateCardPublished"), rateCardId: id, rateCardCode: code, validFrom: date, checksum }),
  /** TAR-02 → TAR-04. */
  GuidelinePublished: z.object({ name: z.literal("GuidelinePublished"), guidelineId: id, guidelineCode: code, validFrom: date, checksum }),
  /** TAR-03 → TAR-04. */
  InsurerOverridePublished: z.object({
    name: z.literal("InsurerOverridePublished"),
    insurerOverrideId: id,
    insurerId: id,
    overrideCode: code,
    validFrom: date,
    checksum,
  }),
  /** IAM-01 → IAM-04, WS-04. (confirm: payload not named; the user id is what both handlers need) */
  UserDisabled: z.object({ name: z.literal("UserDisabled"), userId: id }),
  /** IAM-01 → WS-04: the roles of a user changed; a handler reads the roles in force (OQ-88). */
  UserRolesChanged: z.object({ name: z.literal("UserRolesChanged"), userId: id }),
  /** IAM-10 → IAM-04, WS-04. (confirm: payload not named) */
  UserAnonymised: z.object({ name: z.literal("UserAnonymised"), userId: id }),
  /**
   * AP-10 → PRT-02, POL-02. The owner tells a handler whether the document is its own (a
   * document belongs to exactly one partner, policy, quote or batch, `ck_documents_one_owner`).
   * (confirm: payload not named)
   */
  DocumentScanned: z.object({
    name: z.literal("DocumentScanned"),
    documentId: id,
    documentType: z.string().regex(/^[a-z0-9_]+$/),
    owner: z.object({ kind: z.enum(["partner", "policy", "quote", "batch"]), id }),
    scanStatus: z.enum(["clean", "infected", "error"]),
  }),
} as const;

export type DomainEventName = keyof typeof EVENT_SCHEMAS;

type EventMap = { [N in DomainEventName]: z.infer<(typeof EVENT_SCHEMAS)[N]> };

/** Every domain event of doc 14 §5; an unknown name is a type error. */
export type DomainEvent = EventMap[DomainEventName];

/** The event of one name. */
export type EventOf<N extends DomainEventName> = EventMap[N];

export const DOMAIN_EVENT_NAMES = Object.freeze(Object.keys(EVENT_SCHEMAS) as DomainEventName[]);
