/**
 * PRT-02 kyc (specs/18 "## PRT-02"): the regulated data of a partner. PAN and bank account are encrypted,
 * masked on read and leave in clear only through the two functions that say why. The only writer of `partners.kyc`.
 */
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import type { Principal } from "../../platform/authz/index.js";
import type { Crypto } from "../../platform/crypto/index.js";
import type { Db } from "../../platform/db/index.js";
import type { Documents, VerificationDecision, DocumentRef } from "../../platform/documents/index.js";
import type { Events } from "../../platform/events/index.js";
import { problem } from "../../platform/http/index.js";
import type { KycGate, Partners } from "../partners/index.js";

export interface KycInput {
  pan?: string;
  aadhaarLastFourDigits?: string | null;
  bankAccountNumber?: string;
  ifscCode?: string;
  bankName?: string;
  accountHolderName?: string;
  addressLine1?: string;
  addressLine2?: string | null;
  city?: string;
  stateCode?: string;
  pinCode?: string;
  licenceNumber?: string | null;
  licenceExpiresOn?: string | null;
}

export interface KycMasked {
  pan_masked: string;
  aadhaar_last_four_digits: string | null;
  bank_account_masked: string;
  ifsc_code: string;
  bank_name: string;
  account_holder_name: string;
  address_line_1: string;
  address_line_2: string | null;
  city: string;
  state_code: string;
  pin_code: string;
  licence_number: string | null;
  licence_expires_on: string | null;
}

export type Gates = Record<KycGate, boolean>;

/** `duplicate_pan` is answered like a malformed PAN; it is a value so that its audit row is committed. */
export type PutKycOutcome = { ok: true; kyc: KycMasked } | { ok: false; reason: "duplicate_pan" };

const REQUIRED = { pan: "pan", bankAccountNumber: "bank_account_number", ifscCode: "ifsc_code", bankName: "bank_name", accountHolderName: "account_holder_name",
  addressLine1: "address_line_1", city: "city", stateCode: "state_code", pinCode: "pin_code" } as const;

/** The document that proves each group of fields: changing a field withdraws its earlier verification. */
const PROVEN_BY = {
  pan: ["pan_hash"],
  bank_passbook: ["bank_account_encrypted", "ifsc_code", "account_holder_name"],
  licence: ["licence_number", "licence_expires_on"],
} as const;

export const maskPan = (pan: string): string => `${pan.slice(0, 2)}${"*".repeat(pan.length - 4)}${pan.slice(-2)}`;
export const maskAccount = (account: string): string => `${"*".repeat(Math.max(4, account.length - 4))}${account.slice(-4)}`;

export interface KycDeps {
  crypto: Pick<Crypto, "hmac" | "encryptField" | "decryptField">;
  documents: Documents;
  events: Events;
  setSolicitationAuthority: Partners["setSolicitationAuthority"];
}

export type Kyc = ReturnType<typeof createKyc>;

export function createKyc({ crypto, documents, events, setSolicitationAuthority }: KycDeps) {
  const rowOf = (trx: Db, partnerId: string) => trx.selectFrom("partners.kyc").selectAll().where("partner_id", "=", partnerId).executeTakeFirst();
  const plain = (blob: Uint8Array) => crypto.decryptField(new Uint8Array(blob));

  async function masked(row: NonNullable<Awaited<ReturnType<typeof rowOf>>>): Promise<KycMasked> {
    return {
      pan_masked: maskPan(await plain(row.pan_encrypted)), aadhaar_last_four_digits: row.aadhaar_last_four_digits,
      bank_account_masked: maskAccount(await plain(row.bank_account_encrypted)), ifsc_code: row.ifsc_code, bank_name: row.bank_name,
      account_holder_name: row.account_holder_name, address_line_1: row.address_line_1, address_line_2: row.address_line_2, city: row.city,
      state_code: row.state_code, pin_code: row.pin_code, licence_number: row.licence_number, licence_expires_on: row.licence_expires_on,
    };
  }

  async function kycGates(trx: Db, partnerId: string): Promise<Gates> {
    const row = await rowOf(trx, partnerId);
    const verified = async (type: "pan" | "bank_passbook" | "licence") => (await documents.verified(trx, { partnerId }, type)).length > 0;
    if (row === undefined) return { pan: false, bank: false, authority_to_solicit: false };
    const { rows } = await sql<{ today: string }>`select (now() at time zone 'Asia/Kolkata')::date::text as today`.execute(trx);
    const today = rows[0]?.today ?? "";
    const lapsed = row.licence_expires_on !== null && row.licence_expires_on < today;
    // A renewal waiting for its check leaves the authority of the licence it replaced until that one expires (OQ-83).
    const held = row.held_licence_expires_on !== null && row.held_licence_expires_on >= today;
    return {
      pan: await verified("pan"),
      bank: await verified("bank_passbook"),
      authority_to_solicit: row.licence_number !== null && ((!lapsed && (await verified("licence"))) || held),
    };
  }

  async function settle(trx: Db, partnerId: string, before: Gates): Promise<Gates> {
    const after = await kycGates(trx, partnerId);
    await setSolicitationAuthority(trx, partnerId, after.authority_to_solicit);
    if ((Object.keys(after) as KycGate[]).some((gate) => after[gate] !== before[gate])) {
      const lost = (Object.keys(after) as KycGate[]).filter((gate) => before[gate] && !after[gate]);
      await events.publish(trx, { name: "PartnerKycVerified", partnerId, gates: after, ...(lost.length === 0 ? {} : { lost }) });
    }
    return after;
  }

  return {
    kycGates,
    settle,

    async getKycMasked(trx: Db, partnerId: string): Promise<KycMasked> {
      const row = await rowOf(trx, partnerId);
      if (row === undefined) throw problem("not_found");
      return masked(row);
    },

    /** The masked KYC, or `null` while none is recorded. */
    async findKycMasked(trx: Db, partnerId: string): Promise<KycMasked | null> {
      const row = await rowOf(trx, partnerId);
      return row === undefined ? null : masked(row);
    },

    async putKyc(trx: Db, staff: Principal, partnerId: string, input: KycInput): Promise<PutKycOutcome> {
      await sql`select pg_advisory_xact_lock(hashtext(${`partners.kyc:${partnerId}`}))`.execute(trx);
      const before = await rowOf(trx, partnerId);
      if (before === undefined) {
        const missing = (Object.keys(REQUIRED) as (keyof typeof REQUIRED)[]).filter((key) => input[key] === undefined);
        if (missing.length > 0) throw problem("validation_failed", { errors: Object.fromEntries(missing.map((key) => [REQUIRED[key], ["Required"]])) });
      }
      const gates = await kycGates(trx, partnerId);
      const set: Record<string, string | Uint8Array | null> = {};
      if (input.pan !== undefined) {
        const hash = crypto.hmac(input.pan);
        if (hash !== before?.pan_hash) {
          const { rows } = await sql<{ taken: boolean }>`select partners.pan_hash_taken_elsewhere(${hash}, ${partnerId}::uuid) as taken`.execute(trx);
          if (rows[0]?.taken === true) {
            await audit(trx, { action: "partner_duplicate_pan_refused", entityType: "partner", entityId: partnerId });
            return { ok: false, reason: "duplicate_pan" };
          }
          set["pan_hash"] = hash;
          set["pan_encrypted"] = await crypto.encryptField(input.pan);
        }
      }
      if (input.bankAccountNumber !== undefined && (before === undefined || (await plain(before.bank_account_encrypted)) !== input.bankAccountNumber)) {
        set["bank_account_encrypted"] = await crypto.encryptField(input.bankAccountNumber);
      }
      const texts = { ifsc_code: input.ifscCode, bank_name: input.bankName, account_holder_name: input.accountHolderName, address_line_1: input.addressLine1,
        address_line_2: input.addressLine2, city: input.city, state_code: input.stateCode, pin_code: input.pinCode, licence_number: input.licenceNumber,
        licence_expires_on: input.licenceExpiresOn, aadhaar_last_four_digits: input.aadhaarLastFourDigits };
      for (const [column, value] of Object.entries(texts)) {
        if (value !== undefined && value !== (before as Record<string, unknown> | undefined)?.[column]) set[column] = value;
      }
      if (before !== undefined && ("licence_number" in set || "licence_expires_on" in set)) {
        // The authority of a verified licence holds while its renewal waits for a check, until the old one expires (OQ-83).
        const renewed = ("licence_number" in set ? set["licence_number"] : before.licence_number) !== null;
        const provenByDocument = (await documents.verified(trx, { partnerId }, "licence")).length > 0;
        const heldUntil = gates.authority_to_solicit && renewed ? (provenByDocument ? before.licence_expires_on : before.held_licence_expires_on) : null;
        if (heldUntil !== before.held_licence_expires_on) set["held_licence_expires_on"] = heldUntil;
      }
      if (Object.keys(set).length > 0) {
        if (before === undefined) await trx.insertInto("partners.kyc").values({ partner_id: partnerId, ...set } as never).execute();
        else await trx.updateTable("partners.kyc").set(set as never).where("partner_id", "=", partnerId).execute();
        await audit(trx, { action: before === undefined ? "partner_kyc_created" : "partner_kyc_updated", entityType: "partner", entityId: partnerId,
          fieldChanges: Object.fromEntries(Object.keys(set).map((column) => [column, "changed" as const])) });
        if (before !== undefined) {
          for (const [type, columns] of Object.entries(PROVEN_BY) as [keyof typeof PROVEN_BY, readonly string[]][]) {
            if (!columns.some((column) => column in set)) continue;
            const holding = type === "licence" && ("held_licence_expires_on" in set ? set["held_licence_expires_on"] : before.held_licence_expires_on) !== null;
            const reason = holding ? "A renewed licence was recorded; this one keeps the authority to solicit until it expires or the renewal is verified"
              : "The details changed after this document was verified";
            for (const document of await documents.verified(trx, { partnerId }, type)) {
              await documents.setVerification(trx, staff, document.document_id, { status: "rejected", reason });
            }
          }
        }
        await settle(trx, partnerId, gates);
      }
      const row = await rowOf(trx, partnerId);
      if (row === undefined) throw problem("not_found");
      return { ok: true, kyc: await masked(row) };
    },

    async decideDocument(trx: Db, staff: Principal, partnerId: string, documentId: string, decision: VerificationDecision): Promise<DocumentRef> {
      await sql`select pg_advisory_xact_lock(hashtext(${`partners.kyc:${partnerId}`}))`.execute(trx);
      const found = (await documents.list(trx, staff, { partnerId })).find((document) => document.document_id === documentId);
      if (found === undefined) throw problem("not_found");
      const row = await rowOf(trx, partnerId);
      const recorded = found.document_type === "licence" ? row?.licence_number != null
        : found.document_type === "aadhaar" ? row?.aadhaar_last_four_digits != null : row !== undefined;
      if (decision.status === "verified" && !recorded) {
        throw problem("kyc_field_missing", { status: 409, detail: "Record the details this document proves first." });
      }
      const gates = await kycGates(trx, partnerId);
      const document = await documents.setVerification(trx, staff, documentId, decision);
      if (found.document_type === "licence" && decision.status === "verified" && row?.held_licence_expires_on != null) {
        // The renewal is verified: the licence it replaced no longer stands in for it.
        await trx.updateTable("partners.kyc").set({ held_licence_expires_on: null }).where("partner_id", "=", partnerId).execute();
        await audit(trx, { action: "partner_kyc_updated", entityType: "partner", entityId: partnerId, fieldChanges: { held_licence_expires_on: "changed" } });
      }
      await settle(trx, partnerId, gates);
      return document;
    },

    async getPanForStatutoryExport(trx: Db, partnerId: string, purpose: string): Promise<string> {
      const row = await rowOf(trx, partnerId);
      if (row === undefined) throw problem("not_found");
      await audit(trx, { action: "partner_pan_disclosed", entityType: "partner", entityId: partnerId, metadata: { purpose } });
      return plain(row.pan_encrypted);
    },
  };
}
