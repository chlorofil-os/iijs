/**
 * POL-04 policy-extraction, the routes (doc 06 §6 `POST /extract/policy`).
 *
 *  - `POST /extract/policy {document_id}` → `202 {job_id}`. The file is one already stored through AP-10 (a policy's
 *    document) that the caller may read; doc 06 writes a multipart upload, but the LLD's input is a stored, scanned
 *    document, and a file needs an owner to be stored. (confirm, OQ-94)
 *  - `GET /extract/policy/{id}`: the draft, for the user who asked. Doc 06 reads the result from `GET /import-jobs/{id}`,
 *    POL-03's route for operations only; a route of its own keeps the units apart and lets a partner read its draft.
 *    (confirm, OQ-94) A job that ended without a draft answers its problem: `502 extraction_failed` for the model or
 *    the reader, `403 feature_disabled` when AI-1 was switched off before it ran.
 */
import { z } from "zod";
import { audit } from "../../platform/audit/index.js";
import { accessFor, actorOf, principalOf, requireModule } from "../../platform/authz/index.js";
import type { Principal } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import type { DocumentRef, Documents } from "../../platform/documents/index.js";
import { problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import type { Jobs, QueueDef } from "../../platform/jobs/index.js";
import type { Llm } from "../../platform/llm/index.js";
import type { BookingDraft } from "./draft-schema.js";

/** How long a draft is kept for its reader. (confirm, OQ-94) */
export const KEEP_DRAFT_HOURS = 24;

/** The codes a finished job may answer with instead of a draft, and their statuses. */
export const FAILURE_STATUS = { extraction_failed: 502, feature_disabled: 403, document_not_scanned: 409, not_found: 404, forbidden: 403 } as const;
export type FailureCode = keyof typeof FAILURE_STATUS;

/** The object kept per extraction: who asked, and the draft or the failure once the job has run. */
export interface StoredExtraction {
  requested_by: string;
  outcome?: { ok: true; draft: BookingDraft } | { ok: false; code: FailureCode };
}

export const jobSchema = z.object({
  extractionId: z.uuid(), documentId: z.uuid(), requestedBy: z.uuid(),
  roles: z.array(z.string().regex(/^[a-z_]+$/)).min(1).max(10), partnerId: z.uuid().optional(),
}).strict();
export type ExtractionJob = z.output<typeof jobSchema>;

const STAFF = ["operations", "super_admin"];
const READABLE = new Set(["application/pdf", "image/png", "image/jpeg"]);
const POLICY_FILES = new Set(["current_policy", "prior_policy"]);

/** A current or prior policy file of a policy, of a type the reader takes. */
export function isPolicyFile(ref: DocumentRef): boolean {
  return ref.owner.kind === "policy" && POLICY_FILES.has(ref.document_type) && READABLE.has(ref.media_type);
}

export interface ExtractionRoutesDeps {
  db: Database;
  jobs: Jobs;
  documents: Documents;
  llm: Pick<Llm, "enabled">;
  readerConfigured: boolean;
  flagsOn: () => Promise<boolean>;
  selfBookingEnabled: () => Promise<boolean>;
  partnerCanBook: (trx: Db, principal: Principal, selfBooking: boolean) => Promise<boolean>;
  queue: QueueDef<ExtractionJob>;
  cleanup: QueueDef<{ extractionId: string }>;
  put: (id: string, value: StoredExtraction) => Promise<void>;
  get: (id: string) => Promise<StoredExtraction | null>;
  newId: () => string;
}

export function extractionRoutes(deps: ExtractionRoutesDeps): Route[] {
  const { db, jobs, documents, llm, queue, cleanup, put, get } = deps;
  return [
    route({ method: "POST", path: "/extract/policy", access: accessFor("POST", "/extract/policy"), body: z.object({ document_id: z.uuid() }),
      handler: async ({ request, body, reply }) => {
        const principal = principalOf(request);
        // Settings first: never inside a transaction.
        if (!deps.readerConfigured || !llm.enabled) throw problem("feature_disabled", { status: 403, detail: "Reading policy files is not configured." });
        if (!(await deps.flagsOn())) throw problem("feature_disabled", { status: 403, detail: "Reading policy files is switched off." });
        const staff = principal.roles.some((role) => STAFF.includes(role));
        const selfBooking = staff ? true : await deps.selfBookingEnabled();
        const extractionId = deps.newId();
        await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "extraction");
          if (!staff && !(await deps.partnerCanBook(trx, principal, selfBooking))) throw problem("forbidden", { detail: "Booking is not enabled for this partner." });
          const ref = await documents.find(trx, principal, body.document_id);
          if (ref.virus_scan_status !== "clean") throw problem("document_not_scanned", { status: 409, detail: "The file has not passed the malware scan yet." });
          // A policy's own file only: KYC documents (Aadhaar, PAN, bank) are never read here.
          if (!isPolicyFile(ref)) throw problem("validation_failed", { errors: { document_id: ["Is not a policy file (current or prior policy, PDF, PNG or JPEG)"] } });
          await put(extractionId, { requested_by: principal.userId });
          await jobs.enqueue(trx, queue, {
            extractionId, documentId: ref.document_id, requestedBy: principal.userId, roles: [...principal.roles],
            ...(principal.partnerId === undefined ? {} : { partnerId: principal.partnerId }),
          }, { singletonKey: extractionId });
          await jobs.enqueue(trx, cleanup, { extractionId }, { startAfter: new Date(Date.now() + KEEP_DRAFT_HOURS * 3_600_000) });
          await audit(trx, { action: "policy.extraction_requested", entityType: "policy_extraction", entityId: extractionId, metadata: { document_id: ref.document_id, document_type: ref.document_type } });
        });
        void reply.code(202);
        return { job_id: extractionId };
      } }),
    route({ method: "GET", path: "/extract/policy/:id", access: accessFor("GET", "/extract/policy/:id"),
      handler: async ({ request, params, reply }) => {
        const id = z.uuid().safeParse(params["id"]);
        if (!id.success) throw problem("not_found");
        const principal = principalOf(request);
        const stored = await get(id.data);
        if (stored === null || stored.requested_by !== principal.userId) throw problem("not_found");
        void reply.header("Cache-Control", "private, no-store");
        if (stored.outcome?.ok === true) return { state: "completed", draft: stored.outcome.draft };
        if (stored.outcome !== undefined) throw problem(stored.outcome.code, { status: FAILURE_STATUS[stored.outcome.code] });
        const state = await db.withTransaction(actorOf(request), (trx) => jobs.latestState(trx, queue, id.data));
        if (state === "failed") throw problem("extraction_failed", { status: 502, detail: "The policy file could not be read." });
        return { state: "pending" };
      } }),
  ];
}
