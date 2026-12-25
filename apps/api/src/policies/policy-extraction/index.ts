/**
 * POL-04 policy-extraction (specs/18 "## POL-04"): a policy PDF or image, stored through AP-10 and scanned clean,
 * read into a booking DRAFT for a person to check (AI-1, doc 12 §5, doc 13 §9, OQ-47). It books nothing and owns
 * no table: the draft is kept as a private object of the job for 24 hours and then deleted.
 *
 *  - Off by default: AP-11 `features.flags.ai_features` and `ai.policy_extraction` both on, an AP-19 driver and
 *    the pdfprep sidecar configured; otherwise `403 feature_disabled`.
 *  - A background job of AP-08 (doc 14 §3.5 lists AP-08 for this unit, so the LLD's confirm note on the scan hook
 *    is settled that way: the route enqueues, after the scan; it does not wait for AP-10's scan event). (confirm)
 *  - The job reads the file through AP-10 (`readScanned`, the owner's DocumentOwnerPolicy), then AP-19
 *    `extractStructured`, whose AP-00 gate (extract.ts) has the sidecar read the text and masks it here.
 *  - Nothing reaches POL-02: the draft is submitted by a person through `POST /policies`, which applies every rule.
 */
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { z } from "zod";
import { resolveInsurerAlias } from "../../catalog/catalog/index.js";
import { audit } from "../../platform/audit/index.js";
import type { Principal } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import type { Documents } from "../../platform/documents/index.js";
import { ProblemError } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { deadLetterOf } from "../../platform/jobs/index.js";
import type { JobContext, Jobs, QueueDef } from "../../platform/jobs/index.js";
import type { Llm } from "../../platform/llm/index.js";
import type { Storage } from "../../platform/storage/index.js";
import { filledCount } from "./draft-schema.js";
import type { BookingDraft } from "./draft-schema.js";
import { runExtraction } from "./extract.js";
import { FAILURE_STATUS, extractionRoutes, isPolicyFile, jobSchema } from "./routes.js";
import type { ExtractionJob, FailureCode, StoredExtraction } from "./routes.js";

export { createDocumentPreparer } from "./extract.js";
export type { DocumentPreparer, ExtractionOutcome, PreparerDeps } from "./extract.js";
export { MODEL_FIELDS, modelSchema, normaliseAmount, normaliseDate, toDraft } from "./draft-schema.js";
export type { BookingDraft, CoverType, DraftField, Lob, ModelOutput } from "./draft-schema.js";
export { MaskingError, containsIdentifier, maskDocumentText, verhoeffCheckDigit, verhoeffValid } from "./masking.js";
export type { MaskCounts } from "./masking.js";
export { EXTRACTION_INSTRUCTIONS, EXTRACTION_PURPOSE } from "./prompt.js";

export { FAILURE_STATUS, KEEP_DRAFT_HOURS } from "./routes.js";
export type { ExtractionJob, FailureCode, StoredExtraction } from "./routes.js";

export interface PolicyExtractionDeps {
  db: Database;
  jobs: Jobs;
  storage: Storage;
  documents: Documents;
  llm: Pick<Llm, "enabled" | "extractStructured">;
  /** The pdfprep sidecar is configured (AP-01 PDFPREP_ADDRESS). */
  readerConfigured: boolean;
  /** Both AI-1 flags on; a settings read, so never inside a transaction. */
  flagsOn: () => Promise<boolean>;
  /** PRT-01, for a partner caller: booking is enabled globally (a setting, read before the transaction)… */
  selfBookingEnabled: () => Promise<boolean>;
  /** …and for this partner. */
  partnerCanBook: (trx: Db, principal: Principal, selfBooking: boolean) => Promise<boolean>;
}

export interface PolicyExtraction {
  queue: QueueDef<ExtractionJob>;
  cleanup: QueueDef<{ extractionId: string }>;
  routes: Route[];
  /** The LLD's `extractDraft`: the job's work for one stored document, as the requester. */
  extractDraft(ctx: JobContext, principal: Principal, documentId: string): Promise<{ ok: true; draft: BookingDraft } | { ok: false; code: FailureCode; reason: string }>;
}

export function createPolicyExtraction(deps: PolicyExtractionDeps): PolicyExtraction {
  const { jobs, storage, documents, llm } = deps;
  const key = (id: string): string => `extractions/${id}`;
  const put = async (id: string, value: StoredExtraction): Promise<void> => {
    const bytes = Buffer.from(JSON.stringify(value));
    await storage.store.put(key(id), Readable.from([bytes]), { mediaType: "application/json", sizeBytes: bytes.length, sha256: storage.sha256(bytes) });
  };
  const get = async (id: string): Promise<StoredExtraction | null> => {
    try {
      return JSON.parse((await buffer(await storage.store.get(key(id)))).toString("utf8")) as StoredExtraction;
    } catch (error) {
      if ((error as { kind?: unknown }).kind === "not_found") return null;
      throw error;
    }
  };

  const cleanup = jobs.defineQueue<{ extractionId: string }>({
    name: "policies.extract-cleanup", schema: z.object({ extractionId: z.uuid() }).strict(), retryLimit: 5, retryBackoff: true, deadLetter: deadLetterOf("policies.extract-cleanup"),
    async handler({ extractionId }) {
      await storage.store.delete(key(extractionId));
    },
  });

  async function extractDraft(ctx: JobContext, principal: Principal, documentId: string): ReturnType<PolicyExtraction["extractDraft"]> {
    let file: { bytes: Uint8Array; mediaType: string };
    try {
      const read = await ctx.withTransaction((trx) => documents.readScanned(trx, principal, documentId));
      if (!isPolicyFile(read.ref)) return { ok: false as const, code: "not_found" as const, reason: "not_a_policy_file" };
      file = { bytes: read.bytes, mediaType: read.ref.media_type };
    } catch (error) {
      if (error instanceof ProblemError && error.code in FAILURE_STATUS) return { ok: false as const, code: error.code as FailureCode, reason: error.code };
      throw error;
    }
    return runExtraction({
      llm, file, userId: principal.userId, signal: ctx.signal,
      insurerSlug: async (name) => (await ctx.withTransaction((trx) => resolveInsurerAlias(trx, name)))?.slug ?? null,
    });
  }

  const queue = jobs.defineQueue<ExtractionJob>({
    // One retry, and only for a fault of our own: an upstream failure is an answer (502), not a reason to call the model again.
    name: "policies.extract", schema: jobSchema, retryLimit: 1, retryBackoff: true, exclusive: true, deadLetter: deadLetterOf("policies.extract"),
    async handler(job, ctx) {
      const stored = await get(job.extractionId);
      if (stored === null || stored.outcome !== undefined) return;
      const principal = { userId: job.requestedBy, roles: job.roles, ...(job.partnerId === undefined ? {} : { partnerId: job.partnerId }) } as unknown as Principal;
      const outcome = await extractDraft(ctx, principal, job.documentId);
      await put(job.extractionId, { requested_by: job.requestedBy, outcome: outcome.ok ? outcome : { ok: false, code: outcome.code } });
      const facts = outcome.ok
        ? { outcome: "draft", filled_count: filledCount(outcome.draft), warning_count: outcome.draft.warnings.length }
        : { outcome: outcome.code, reason: outcome.reason };
      await ctx.withTransaction((trx) => audit(trx, { action: "policy.extracted", entityType: "policy_extraction", entityId: job.extractionId,
        metadata: { document_id: job.documentId, requested_by_user_id: job.requestedBy, ...facts } }));
      ctx.logger.info("policy extraction finished", { extraction_id: job.extractionId, ...facts });
    },
  });

  const routes = extractionRoutes({ ...deps, queue, cleanup, put, get, newId: randomUUID });
  return { queue, cleanup, routes, extractDraft };
}
