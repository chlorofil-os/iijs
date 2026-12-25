/** PRT-02 the routes of doc 06 §5: masked KYC, partner documents and their verification. */
import { z } from "zod";
import { accessFor, actorOf, principalOf, requireModule } from "../../platform/authz/index.js";
import type { DocumentOwnerPolicy } from "../../platform/documents/index.js";
import { DOCUMENT_TYPES, type Documents, type UploadDocumentType } from "../../platform/documents/index.js";
import type { Database } from "../../platform/db/index.js";
import { isoDate, problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { partnerIdOf } from "../partners/index.js";
import type { Partners } from "../partners/index.js";
import type { Kyc } from "./service.js";

/** Twelve digits written like an Aadhaar number. A full number is refused wherever it is typed (OQ-42). */
const FULL_AADHAAR = /(?<!\d)\d{4}[ -]?\d{4}[ -]?\d{4}(?!\d)/;
const text = (max: number) => z.string().trim().min(1).max(max).refine((value) => !FULL_AADHAAR.test(value), "Never enter a full Aadhaar number");
const kycBody = z.strictObject({
  pan: z.string().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, "The PAN cannot be used").optional(),
  aadhaar_last_four_digits: z.string().regex(/^[0-9]{4}$/, "Only the last four digits").nullable().optional(),
  bank_account_number: z.string().regex(/^[0-9A-Z]{6,20}$/).optional(),
  ifsc_code: z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/).optional(),
  bank_name: text(200).optional(), account_holder_name: text(200).optional(),
  address_line_1: text(300).optional(), address_line_2: text(300).nullable().optional(), city: text(100).optional(),
  state_code: z.string().regex(/^[0-9]{2}$/, "Expected the two-digit GST state code").optional(), pin_code: z.string().regex(/^[0-9]{6}$/).optional(),
  licence_number: text(100).nullable().optional(), licence_expires_on: isoDate.nullable().optional(),
});
const decisionBody = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("verified") }),
  z.strictObject({ status: z.literal("rejected"), reason: z.string().trim().min(1).max(500) }),
]);
const isType = (value: string | undefined): value is UploadDocumentType => value !== undefined && (DOCUMENT_TYPES.partner as readonly string[]).includes(value);

/** Operations handle every partner's documents, finance reads them, a partner uploads and reads its own. */
export const partnerDocumentPolicy: DocumentOwnerPolicy = {
  canUpload: async (p, owner) => p.roles.some((role) => role === "operations" || role === "super_admin") || ("partnerId" in owner && p.partnerId === owner.partnerId),
  canRead: async (p, owner) => p.roles.some((role) => role === "operations" || role === "finance" || role === "super_admin") || ("partnerId" in owner && p.partnerId === owner.partnerId),
  canVerify: async (p) => p.roles.some((role) => role === "operations" || role === "super_admin"),
};

export function kycRoutes({ db, kyc, partners, documents }: { db: Database; kyc: Kyc; partners: Partners; documents: Documents }): Route[] {
  return [
    route({ method: "GET", path: "/partners/:id/kyc", access: accessFor("GET", "/partners/:id/kyc"),
      handler: async ({ request, params, reply }) => {
        void reply.header("Cache-Control", "no-store");
        return db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "partners");
          // An unknown partner is `404`; one with nothing recorded yet answers `kyc: null` with its gates.
          const id = (await partners.getPartner(trx, partnerIdOf(principalOf(request), params["id"]))).partnerId;
          return { kyc: await kyc.findKycMasked(trx, id), gates: await kyc.kycGates(trx, id) };
        });
      } }),

    route({ method: "PUT", path: "/partners/:id/kyc", access: accessFor("PUT", "/partners/:id/kyc"), body: kycBody,
      handler: async ({ request, params, body, reply }) => {
        const principal = principalOf(request);
        const outcome = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "partners");
          const id = (await partners.getPartner(trx, partnerIdOf(principal, params["id"]))).partnerId;
          return kyc.putKyc(trx, principal, id, Object.fromEntries(Object.entries({
            pan: body.pan, aadhaarLastFourDigits: body.aadhaar_last_four_digits, bankAccountNumber: body.bank_account_number, ifscCode: body.ifsc_code,
            bankName: body.bank_name, accountHolderName: body.account_holder_name, addressLine1: body.address_line_1, addressLine2: body.address_line_2,
            city: body.city, stateCode: body.state_code, pinCode: body.pin_code, licenceNumber: body.licence_number, licenceExpiresOn: body.licence_expires_on,
          }).filter(([, value]) => value !== undefined)));
        });
        if (!outcome.ok) throw problem("validation_failed", { errors: { pan: ["The PAN cannot be used"] } });
        void reply.header("Cache-Control", "no-store");
        return outcome.kyc;
      } }),

    route({ method: "GET", path: "/partners/:id/documents", access: accessFor("GET", "/partners/:id/documents"),
      handler: ({ request, params }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "partners");
        const principal = principalOf(request);
        return { data: await documents.list(trx, principal, { partnerId: partnerIdOf(principal, params["id"]) }) };
      }) }),

    route({ method: "POST", path: "/partners/:id/documents", access: accessFor("POST", "/partners/:id/documents"),
      handler: async ({ request, params, reply }) => {
        const principal = principalOf(request);
        const partnerId = partnerIdOf(principal, params["id"]);
        const upload = await documents.readUpload(request);
        const type = upload.fields["document_type"];
        if (!isType(type)) throw problem("validation_failed", { errors: { document_type: [`must be one of ${DOCUMENT_TYPES.partner.join(", ")}`] } });
        const stored = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "partners");
          const partner = await partners.getPartner(trx, partnerId);
          if (partner.status === "terminated") throw problem("conflict", { detail: "The partner is terminated." });
          return documents.upload(trx, principal, { partnerId }, type, upload);
        });
        void reply.code(201);
        return stored;
      } }),

    route({ method: "POST", path: "/partners/:id/documents/:doc/verify", access: accessFor("POST", "/partners/:id/documents/:doc/verify"), body: decisionBody,
      handler: ({ request, params, body }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "partners");
        const principal = principalOf(request);
        return kyc.decideDocument(trx, principal, partnerIdOf(principal, params["id"]), params["doc"] ?? "", body);
      }) }),
  ];
}
