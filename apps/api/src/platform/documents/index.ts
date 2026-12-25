// AP-10 documents: public interface (specs/16 "## AP-10"). One document store for partner KYC
// files, policy files and quote PDFs: `platform.documents` rows, bytes in AP-09 storage.
//
//  - upload: size <= 5 MB, media type sniffed against PDF / JPEG / PNG (the client's type is
//    ignored), SHA-256 computed, bytes stored under a random key, row inserted as the next
//    version of (owner, document_type); a re-upload never overwrites (behaviour 2);
//  - every upload enqueues the scan job in the caller's transaction (behaviour 3);
//  - verification columns are the only updatable ones (behaviour 4, grants and trigger);
//  - who may upload, read or verify is decided by the owning module through the
//    `DocumentOwnerPolicy` port, one per owner kind (behaviour 5); download is by document id
//    only and answers a signed URL valid 10 minutes;
//  - generated PDFs enter through `storeGenerated` as the system actor (behaviour 6);
//  - the `Purger` releases the bytes of quote PDFs with the quote subjects (behaviour 7).
//
// Like AP-08, the unit is built by AP-00 (`createDocuments`) and handed to the units that list
// AP-10. (confirm: factory shape)
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import multipart from "@fastify/multipart";
import type { MultipartFile } from "@fastify/multipart";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { sql } from "kysely";
import { z } from "zod";
import { audit } from "../audit/index.js";
import { toActor } from "../authz/index.js";
import type { Principal } from "../authz/index.js";
import { sha256 } from "../crypto/index.js";
import { DbConstraintError } from "../db/index.js";
import type { Database, Db } from "../db/index.js";
import type { Events } from "../events/index.js";
import type { Purger } from "../housekeeping/index.js";
import { UPLOAD_LIMIT_BYTES, problem } from "../http/index.js";
import { DEFAULT_RETRY, deadLetterOf } from "../jobs/index.js";
import type { JobContext, Jobs, QueueDef } from "../jobs/index.js";
import { DOCUMENT_URL_TTL_SECONDS } from "../storage/index.js";
import type { Storage } from "../storage/index.js";
import { NoScannerError } from "./scan.js";
import type { ScanOutcome, Scanner } from "./scan.js";
import { extensionOf, sniffMediaType } from "./sniff.js";

export { createClamdScanner } from "./clamd.js";
export { PDFPREP_MAX_FILE_BYTES, PDFPREP_MAX_PAGES, PdfprepError, createPdfprepClient } from "./pdfprep.js";
export type { Pdfprep, PdfprepFailure, PdfprepMediaType, PdfprepPage } from "./pdfprep.js";
export { devPassScanner, NoScannerError } from "./scan.js";
export type { ScanOutcome, Scanner } from "./scan.js";
export { extensionOf, sniffMediaType } from "./sniff.js";
export type { AllowedMediaType } from "./sniff.js";

// ---------------------------------------------------------------- types

export type Owner = { partnerId: string } | { policyId: string } | { quoteId: string } | { batchId: string };
export type OwnerKind = "partner" | "policy" | "quote" | "batch";

/** Uploadable document types per owner kind (behaviour 1; doc 05 `documents.document_type`). */
export const DOCUMENT_TYPES = Object.freeze({
  // Aadhaar: the masked copy only (doc 04 §1.2).
  partner: Object.freeze(["aadhaar", "pan", "licence", "bank_passbook"] as const),
  policy: Object.freeze(["current_policy", "prior_policy", "rc", "vehicle_photo"] as const),
  quote: Object.freeze([] as const),
  batch: Object.freeze([] as const),
});

/**
 * Generated quote PDFs belong to the quote. Financial documents belong to the payout batch.
 */
export const GENERATED_DOCUMENT_TYPES = Object.freeze({
  partner: Object.freeze([] as const),
  batch: Object.freeze(["statement", "invoice"] as const),
  policy: Object.freeze([] as const),
  quote: Object.freeze(["pdf"] as const),
});

export type UploadDocumentType = (typeof DOCUMENT_TYPES)[OwnerKind][number];
export type GeneratedDocumentType = (typeof GENERATED_DOCUMENT_TYPES)[OwnerKind][number];
export type DocumentType = UploadDocumentType | GeneratedDocumentType;

/** Decides who may upload, read or verify a document of one owner kind (port, doc 14 §6). */
export interface DocumentOwnerPolicy {
  canUpload(p: Principal, o: Owner, type: string): Promise<boolean>;
  canRead(p: Principal, o: Owner): Promise<boolean>;
  canVerify(p: Principal, o: Owner): Promise<boolean>;
}

/** An uploaded file as the route read it. */
export interface Upload {
  bytes: Uint8Array;
  /** The client's file name: never stored, never part of a key (AP-09 behaviour 1). */
  fileName?: string;
  /** `expires_on` of a licence, ISO date. */
  expiresOn?: string;
}

/** A generated file (PDF) handed in by AP-14. */
export interface GeneratedFile {
  bytes: Uint8Array;
  mediaType: "application/pdf";
}

/** The API shape of a document row (doc 06: snake_case). Never the storage key. */
export interface DocumentRef {
  document_id: string;
  owner: { kind: OwnerKind; id: string };
  document_type: string;
  version_number: number;
  media_type: string;
  size_bytes: number;
  content_sha256: string;
  virus_scan_status: "pending" | "clean" | "infected" | "error";
  status: "pending" | "verified" | "rejected";
  verified_by_user_id: string | null;
  verified_at: string | null;
  rejection_reason: string | null;
  expires_on: string | null;
  uploaded_by_user_id: string;
  created_at: string;
}

export type VerificationDecision = { status: "verified" } | { status: "rejected"; reason: string };

export interface ListOptions {
  documentType?: string;
  /** Only the highest version of each type (the current one). */
  currentOnly?: boolean;
}

export interface Documents {
  /** Registers the policy of one owner kind (PRT-02, POL-02, QUO-03). Once per kind. */
  registerOwnerPolicy(kind: OwnerKind, policy: DocumentOwnerPolicy): void;
  /** Registers the malware scanner (confirm: product). Once. */
  registerScanner(scanner: Scanner): void;
  /** Stores a new version in the caller's transaction (the caller's actor) and enqueues its scan. */
  upload(trx: Db, p: Principal, owner: Owner, type: UploadDocumentType, file: Upload): Promise<DocumentRef>;
  /** A generated document (quote PDF), in a transaction of the `system` actor (behaviour 6). */
  storeGenerated(trx: Db, owner: Owner, type: GeneratedDocumentType, file: GeneratedFile, requestedByUserId: string): Promise<DocumentRef>;
  /** The documents of an owner the principal may read, newest version first. */
  list(trx: Db, p: Principal, owner: Owner, opts?: ListOptions): Promise<DocumentRef[]>;
  /** The current (highest) version of a type, or null: a caller answers `202` while a generated document is not ready. */
  current(trx: Db, owner: Owner, type: DocumentType): Promise<DocumentRef | null>;
  /** Every version of a type that stands verified, newest first: a newer upload waiting for a decision takes nothing away. */
  verified(trx: Db, owner: Owner, type: DocumentType): Promise<DocumentRef[]>;
  /** One document the principal may read (the owner's read check, RLS of the caller's transaction). */
  find(trx: Db, p: Principal, documentId: string): Promise<DocumentRef>;
  /**
   * The bytes of a document the principal may read, for server-side processing (POL-04): refused with
   * `document_not_scanned` (409) unless the malware scan is clean. The read is audited, as a download is.
   */
  readScanned(trx: Db, p: Principal, documentId: string): Promise<{ ref: DocumentRef; bytes: Uint8Array }>;
  /** A signed URL valid 10 minutes, after the owner's read check (behaviour 5). */
  signedDownload(p: Principal, documentId: string): Promise<{ url: string; expires_at: string }>;
  signedUrl(trx: Db, documentId: string): Promise<{ url: string; expires_at: string }>;
  /** Verifies or rejects; refused while the scan is not clean. */
  setVerification(trx: Db, p: Principal, documentId: string, decision: VerificationDecision): Promise<DocumentRef>;
  /** Reads the one file of a `multipart/form-data` upload request (doc 06 §5 KYC upload). */
  readUpload(request: FastifyRequest): Promise<Upload & { fields: Record<string, string> }>;
  /** The AP-20 purger of this unit (behaviour 7). AP-00 registers it. */
  readonly purger: Purger;
  /** The scan queue (AP-08), for AP-00's wiring report. */
  readonly scanQueue: QueueDef<{ documentId: string }>;
  /** Queues the scans that ended while no scanner answered; AP-00 schedules it. */
  readonly rescanQueue: QueueDef<Record<string, never>>;
}

export interface DocumentsDeps {
  /** Local pre-storage verification. Unknown or unreadable Aadhaar documents must fail closed. */
  verifyMaskedAadhaar?: (file: Upload) => Promise<boolean>;
  db: Database;
  jobs: Jobs;
  storage: Storage;
  events: Events;
}

// ---------------------------------------------------------------- helpers

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The quote PDF retention follows its quote subjects (doc 05 §11.1: 2 years). (confirm) */
const QUOTE_PDF_RETENTION_YEARS = 2;
/** Days of the rolling window each sweep re-examines; a missed run is caught up within it. (confirm) */
const PURGE_WINDOW_DAYS = 7;
/** A scan still open after this has run out of retries: the scanner was away. */
const RESCAN_AFTER_MINUTES = 30;
const RESCAN_BATCH = 500;
/** Objects deleted per sweep at most (AP-20 behaviour 4). (confirm) */
const PURGE_BATCH = 500;

export function ownerKindOf(owner: Owner): OwnerKind {
  if ("partnerId" in owner) return "partner";
  if ("policyId" in owner) return "policy";
  if ("batchId" in owner) return "batch";
  return "quote";
}

function ownerIdOf(owner: Owner): string {
  if ("partnerId" in owner) return owner.partnerId;
  if ("policyId" in owner) return owner.policyId;
  if ("batchId" in owner) return owner.batchId;
  return owner.quoteId;
}

function ownerColumns(owner: Owner): { partner_id: string | null; policy_id: string | null; quote_id: string | null; batch_id: string | null } {
  return {
    partner_id: "partnerId" in owner ? owner.partnerId : null,
    policy_id: "policyId" in owner ? owner.policyId : null,
    quote_id: "quoteId" in owner ? owner.quoteId : null,
    batch_id: "batchId" in owner ? owner.batchId : null,
  };
}

function checkOwner(owner: Owner): void {
  if (!UUID.test(ownerIdOf(owner))) throw problem("not_found");
}

function checkType(owner: Owner, type: string): void {
  const allowed: readonly string[] = DOCUMENT_TYPES[ownerKindOf(owner)];
  if (!allowed.includes(type)) {
    const list = allowed.length === 0 ? "none (generated documents only)" : allowed.join(", ");
    throw problem("validation_failed", { errors: { document_type: [`must be one of ${list}`] } });
  }
}

function checkGeneratedType(owner: Owner, type: string): void {
  const allowed: readonly string[] = GENERATED_DOCUMENT_TYPES[ownerKindOf(owner)];
  // A programming error of the generating unit, not a client error.
  if (!allowed.includes(type)) throw new Error(`documents: ${type} is not a generated type of a ${ownerKindOf(owner)}`);
}

interface DocumentRow {
  document_id: string;
  partner_id: string | null;
  policy_id: string | null;
  quote_id: string | null;
  batch_id: string | null;
  document_type: string;
  version_number: number;
  storage_object_key: string;
  media_type: string;
  size_bytes: string;
  content_sha256: string;
  virus_scan_status: string;
  status: string;
  verified_by_user_id: string | null;
  verified_at: string | null;
  rejection_reason: string | null;
  expires_on: string | null;
  uploaded_by_user_id: string;
  created_at: string;
}

const COLUMNS = [
  "document_id",
  "partner_id",
  "policy_id",
  "quote_id",
  "batch_id",
  "document_type",
  "version_number",
  "storage_object_key",
  "media_type",
  "size_bytes",
  "content_sha256",
  "virus_scan_status",
  "status",
  "verified_by_user_id",
  "verified_at",
  "rejection_reason",
  "expires_on",
  "uploaded_by_user_id",
  "created_at",
] as const;

function ownerOfRow(row: DocumentRow): Owner {
  if (row.partner_id !== null) return { partnerId: row.partner_id };
  if (row.policy_id !== null) return { policyId: row.policy_id };
  if (row.quote_id !== null) return { quoteId: row.quote_id };
  if (row.batch_id !== null) return { batchId: row.batch_id };
  // ck_documents_one_owner makes this unreachable.
  throw new Error("document row without an owner");
}

function toRef(row: DocumentRow): DocumentRef {
  const owner = ownerOfRow(row);
  return {
    document_id: row.document_id,
    owner: { kind: ownerKindOf(owner), id: ownerIdOf(owner) },
    document_type: row.document_type,
    version_number: row.version_number,
    media_type: row.media_type,
    size_bytes: Number(row.size_bytes),
    content_sha256: row.content_sha256,
    virus_scan_status: row.virus_scan_status as DocumentRef["virus_scan_status"],
    status: row.status as DocumentRef["status"],
    verified_by_user_id: row.verified_by_user_id,
    verified_at: row.verified_at,
    rejection_reason: row.rejection_reason,
    expires_on: row.expires_on,
    uploaded_by_user_id: row.uploaded_by_user_id,
    created_at: row.created_at,
  };
}

function hasRole(p: Principal, roles: readonly string[]): boolean {
  return p.roles.some((role) => roles.includes(role));
}

/**
 * The policy of an owner kind whose module has not registered one yet: interim, until PRT-02,
 * POL-02 and QUO-03 are wired (confirm). Reads rely on row level security (the row was found
 * under the caller's actor); uploads: operations and super_admin, or a partner for its own
 * partner (RLS checks its policies); quote documents are generated only; verification:
 * operations and super_admin.
 */
const interimOwnerPolicy: DocumentOwnerPolicy = {
  async canUpload(p, o) {
    if ("quoteId" in o || "batchId" in o) return false;
    if (hasRole(p, ["operations", "super_admin"])) return true;
    if ("partnerId" in o) return p.roles.includes("partner") && p.partnerId === o.partnerId;
    return p.roles.includes("partner") && p.partnerId !== undefined;
  },
  async canRead(p, o) {
    return !("batchId" in o) || hasRole(p, ["finance", "super_admin"]) ||
      toActor(p).kind === "partner";
  },
  async canVerify(p, o) {
    return !("quoteId" in o || "batchId" in o) && hasRole(p, ["operations", "super_admin"]);
  },
};

const scanPayload = z.object({ documentId: z.string().regex(UUID) }).strict();

// ---------------------------------------------------------------- the unit

export function createDocuments(deps: DocumentsDeps): Documents {
  const { db, jobs, storage, events } = deps;
  const policies = new Map<OwnerKind, DocumentOwnerPolicy>();
  let scanner: Scanner | undefined;

  const policyOf = (owner: Owner): DocumentOwnerPolicy => policies.get(ownerKindOf(owner)) ?? interimOwnerPolicy;

  async function findRow(trx: Db, documentId: string, forUpdate = false): Promise<DocumentRow> {
    if (!UUID.test(documentId)) throw problem("not_found");
    let query = trx.selectFrom("platform.documents").select(COLUMNS).where("document_id", "=", documentId);
    if (forUpdate) query = query.forUpdate();
    const row = await query.executeTakeFirst();
    // A row the caller's actor cannot see (RLS) is answered as absent.
    if (row === undefined) throw problem("not_found");
    return row as DocumentRow;
  }

  async function insertVersion(
    trx: Db,
    owner: Owner,
    type: string,
    file: { bytes: Uint8Array; mediaType: string; expiresOn?: string },
    uploadedByUserId: string,
  ): Promise<DocumentRow> {
    const columns = ownerColumns(owner);
    const contentSha256 = sha256(file.bytes);
    const key = storage.newKey("documents");
    // Bytes first, then the row: a rolled-back transaction leaves an unreferenced object, never a
    // row without bytes. (confirm: sweeping orphaned objects; the bucket cannot be listed by the app)
    await storage.store.put(key, Readable.from([Buffer.from(file.bytes)]), {
      mediaType: file.mediaType,
      sizeBytes: file.bytes.byteLength,
      sha256: contentSha256,
    });

    // The next version per (owner, type). Two concurrent uploads may pick the same number: the
    // unique constraint refuses the second, answered as 409 (the client retries).
    let latest = trx
      .selectFrom("platform.documents")
      .select((eb) => eb.fn.max("version_number").as("max_version"))
      .where("document_type", "=", type);
    if (columns.partner_id !== null) latest = latest.where("partner_id", "=", columns.partner_id);
    if (columns.policy_id !== null) latest = latest.where("policy_id", "=", columns.policy_id);
    if (columns.quote_id !== null) latest = latest.where("quote_id", "=", columns.quote_id);
    if (columns.batch_id !== null) latest = latest.where("batch_id", "=", columns.batch_id);
    const max = (await latest.executeTakeFirst())?.max_version ?? null;
    const versionNumber = (max === null ? 0 : Number(max)) + 1;

    try {
      const row = await trx
        .insertInto("platform.documents")
        .values({
          ...columns,
          document_type: type,
          version_number: versionNumber,
          storage_object_key: key,
          media_type: file.mediaType,
          size_bytes: file.bytes.byteLength,
          content_sha256: contentSha256,
          expires_on: file.expiresOn ?? null,
          uploaded_by_user_id: uploadedByUserId,
        })
        .returning(COLUMNS)
        .executeTakeFirstOrThrow();
      return row as DocumentRow;
    } catch (error) {
      if (error instanceof DbConstraintError && error.constraintName.startsWith("uq_documents_")) {
        throw problem("conflict", { detail: "Another version of this document was stored at the same time; retry." });
      }
      if (error instanceof DbConstraintError && error.constraintName.startsWith("fk_documents_")) throw problem("not_found");
      throw error;
    }
  }

  async function auditInsert(trx: Db, row: DocumentRow, action: string): Promise<void> {
    const owner = ownerOfRow(row);
    await audit(trx, {
      action,
      entityType: "document",
      entityId: row.document_id,
      metadata: {
        owner_kind: ownerKindOf(owner),
        owner_id: ownerIdOf(owner),
        document_type: row.document_type,
        version_number: row.version_number,
        media_type: row.media_type,
        size_bytes: Number(row.size_bytes),
      },
    });
  }

  // The AV scan job (behaviour 3). Idempotent: a document no longer pending is left alone.
  const scanQueue = jobs.defineQueue<{ documentId: string }>({
    name: "documents.scan",
    schema: scanPayload,
    retryLimit: DEFAULT_RETRY.retryLimit,
    retryBackoff: true,
    deadLetter: deadLetterOf("documents.scan"),
    async handler(payload, ctx: JobContext) {
      const row = await ctx.withTransaction((trx) => findRow(trx, payload.documentId));
      if (row.virus_scan_status !== "pending") return;
      if (scanner === undefined) throw new NoScannerError();

      let outcome: ScanOutcome;
      try {
        const body = await storage.store.get(row.storage_object_key);
        outcome = await scanner.scan(body, { mediaType: row.media_type, sizeBytes: Number(row.size_bytes) });
      } catch (error) {
        ctx.logger.warn("document scan did not complete; retried", { document_id: row.document_id, scanner: scanner.name, error });
        throw error;
      }

      await ctx.withTransaction(async (trx) => {
        const current = await findRow(trx, row.document_id, true);
        if (current.virus_scan_status !== "pending") return;
        await trx
          .updateTable("platform.documents")
          .set({ virus_scan_status: outcome })
          .where("document_id", "=", row.document_id)
          .execute();
        await audit(trx, {
          action: "document.scanned",
          entityType: "document",
          entityId: row.document_id,
          fieldChanges: { virus_scan_status: { before: "pending", after: outcome } },
          metadata: { scanner: scanner?.name ?? "none" },
        });
        const owner = ownerOfRow(row);
        await events.publish(trx, {
          name: "DocumentScanned",
          documentId: row.document_id,
          documentType: row.document_type,
          owner: { kind: ownerKindOf(owner), id: ownerIdOf(owner) },
          scanStatus: outcome,
        });
      });
      // A failed scan alerts operations (behaviour 3): an error log line is the alert source.
      if (outcome !== "clean") {
        ctx.logger.error("document scan failed; verification is blocked", { document_id: row.document_id, scan_status: outcome });
      }
    },
  });

  const rescanQueue = jobs.defineQueue<Record<string, never>>({
    name: "documents.rescan",
    schema: z.object({}).strict() as z.ZodType<Record<string, never>>,
    retryLimit: DEFAULT_RETRY.retryLimit,
    retryBackoff: true,
    deadLetter: deadLetterOf("documents.rescan"),
    async handler(_payload, ctx) {
      const queued = await ctx.withTransaction(async (trx) => {
        const rows = await trx.selectFrom("platform.documents").select("document_id").where("virus_scan_status", "=", "pending")
          .where(sql<boolean>`created_at < now() - make_interval(mins => ${RESCAN_AFTER_MINUTES})`).orderBy("created_at").limit(RESCAN_BATCH).execute();
        for (const row of rows) await jobs.enqueue(trx, scanQueue, { documentId: row.document_id });
        return rows.length;
      });
      if (queued > 0) ctx.logger.warn("documents waited too long for a scan; queued again", { documents: queued });
    },
  });

  const purger: Purger = {
    name: "platform.documents.quote_pdfs",
    schedule: "40 3 * * *", // daily 03:40 IST (confirm)
    async run(now) {
      // The rows stay (documents are never deleted, trigger_documents_no_delete); the bytes of
      // quote PDFs older than the quote-subject retention are released. A rolling window keeps
      // the sweep bounded and idempotent: deleting an absent object is not an error.
      const until = new Date(now);
      until.setUTCFullYear(until.getUTCFullYear() - QUOTE_PDF_RETENTION_YEARS);
      const from = new Date(until.getTime() - PURGE_WINDOW_DAYS * 86_400_000);
      const rows = await db.withTransaction({ kind: "system" }, (trx) =>
        trx
          .selectFrom("platform.documents")
          .select(["document_id", "storage_object_key"])
          .where("quote_id", "is not", null)
          .where("created_at", ">=", from.toISOString())
          .where("created_at", "<", until.toISOString())
          .orderBy("created_at")
          .limit(PURGE_BATCH)
          .execute(),
      );
      let purged = 0;
      for (const row of rows) {
        await storage.store.delete(row.storage_object_key);
        purged += 1;
      }
      return { purged };
    },
  };

  return {
    registerOwnerPolicy(kind, policy) {
      if (policies.has(kind)) throw new Error(`documents: an owner policy for ${kind} is already registered`);
      policies.set(kind, policy);
    },

    registerScanner(next) {
      if (scanner !== undefined) throw new Error("documents: a scanner is already registered");
      scanner = next;
    },

    async upload(trx, p, owner, type, file) {
      checkOwner(owner);
      checkType(owner, type);
      if (!(await policyOf(owner).canUpload(p, owner, type))) throw problem("forbidden");
      if (file.bytes.byteLength === 0) throw problem("validation_failed", { errors: { file: ["is empty"] } });
      if (file.bytes.byteLength > UPLOAD_LIMIT_BYTES) throw problem("payload_too_large");
      const mediaType = sniffMediaType(file.bytes);
      if (mediaType === undefined) {
        throw problem("validation_failed", { errors: { file: ["must be a PDF, JPEG or PNG file"] } });
      }
      if (type === "aadhaar" && !(await deps.verifyMaskedAadhaar?.(file))) {
        throw problem("validation_failed", { errors: { file: ["A verified masked copy is required"] } });
      }
      if (file.expiresOn !== undefined && !ISO_DATE.test(file.expiresOn)) {
        throw problem("validation_failed", { errors: { expires_on: ["must be a date YYYY-MM-DD"] } });
      }
      const row = await insertVersion(trx, owner, type, { bytes: file.bytes, mediaType, ...(file.expiresOn === undefined ? {} : { expiresOn: file.expiresOn }) }, p.userId);
      await auditInsert(trx, row, "document.upload");
      await jobs.enqueue(trx, scanQueue, { documentId: row.document_id });
      return toRef(row);
    },

    async storeGenerated(trx, owner, type, file, requestedByUserId) {
      checkOwner(owner);
      checkGeneratedType(owner, type);
      if (!UUID.test(requestedByUserId)) throw new Error("documents: storeGenerated needs the requesting user id");
      if (sniffMediaType(file.bytes) !== file.mediaType) throw new Error("documents: generated file is not the declared media type");
      // `uploaded_by_user_id` is NOT NULL: a generated document records the user who asked for it.
      // (confirm: no system user exists in iam.users)
      const row = await insertVersion(trx, owner, type, { bytes: file.bytes, mediaType: file.mediaType }, requestedByUserId);
      await auditInsert(trx, row, "document.generated");
      // Generated by the server from a stored snapshot: still scanned like any stored file.
      await jobs.enqueue(trx, scanQueue, { documentId: row.document_id });
      return toRef(row);
    },

    async list(trx, p, owner, opts = {}) {
      checkOwner(owner);
      if (!(await policyOf(owner).canRead(p, owner))) throw problem("forbidden");
      const columns = ownerColumns(owner);
      let query = trx.selectFrom("platform.documents").select(COLUMNS);
      if (columns.partner_id !== null) query = query.where("partner_id", "=", columns.partner_id);
      if (columns.policy_id !== null) query = query.where("policy_id", "=", columns.policy_id);
      if (columns.quote_id !== null) query = query.where("quote_id", "=", columns.quote_id);
      if (columns.batch_id !== null) query = query.where("batch_id", "=", columns.batch_id);
      if (opts.documentType !== undefined) query = query.where("document_type", "=", opts.documentType);
      const rows = (await query.orderBy("document_type").orderBy("version_number", "desc").execute()) as DocumentRow[];
      if (opts.currentOnly !== true) return rows.map(toRef);
      // Rows are ordered by type, newest version first: the first row of each type is current.
      const current: DocumentRow[] = [];
      for (const row of rows) {
        if (current.at(-1)?.document_type !== row.document_type) current.push(row);
      }
      return current.map(toRef);
    },

    async current(trx, owner, type) {
      checkOwner(owner);
      const columns = ownerColumns(owner);
      let query = trx.selectFrom("platform.documents").select(COLUMNS).where("document_type", "=", type);
      if (columns.partner_id !== null) query = query.where("partner_id", "=", columns.partner_id);
      if (columns.policy_id !== null) query = query.where("policy_id", "=", columns.policy_id);
      if (columns.quote_id !== null) query = query.where("quote_id", "=", columns.quote_id);
      if (columns.batch_id !== null) query = query.where("batch_id", "=", columns.batch_id);
      const row = await query.orderBy("version_number", "desc").limit(1).executeTakeFirst();
      return row === undefined ? null : toRef(row as DocumentRow);
    },

    async verified(trx, owner, type) {
      checkOwner(owner);
      const columns = ownerColumns(owner);
      let query = trx.selectFrom("platform.documents").select(COLUMNS).where("document_type", "=", type).where("status", "=", "verified");
      for (const column of ["partner_id", "policy_id", "quote_id", "batch_id"] as const) {
        const id = columns[column];
        if (id !== null) query = query.where(column, "=", id);
      }
      return ((await query.orderBy("version_number", "desc").execute()) as DocumentRow[]).map(toRef);
    },

    async find(trx, p, documentId) {
      const row = await findRow(trx, documentId);
      const owner = ownerOfRow(row);
      if (!(await policyOf(owner).canRead(p, owner))) throw problem("forbidden");
      return toRef(row);
    },

    async readScanned(trx, p, documentId) {
      const ref = await this.find(trx, p, documentId);
      if (ref.virus_scan_status !== "clean") throw problem("document_not_scanned", { status: 409, detail: "The file has not passed the malware scan yet." });
      const row = await findRow(trx, documentId);
      const bytes = await buffer(await storage.store.get(row.storage_object_key));
      await audit(trx, { action: "document.read", entityType: "document", entityId: ref.document_id, metadata: { document_type: ref.document_type, purpose: "processing" } });
      return { ref, bytes: new Uint8Array(bytes) };
    },

    async signedUrl(trx, documentId) {
      const row = await findRow(trx, documentId);
      if (row.virus_scan_status === "infected") throw problem("document_blocked", { status: 409, detail: "The file failed the malware scan." });
      const name = `${row.document_type}-v${String(row.version_number)}.${extensionOf(row.media_type)}`;
      const signed = await storage.store.signedGetUrl(row.storage_object_key, DOCUMENT_URL_TTL_SECONDS, name);
      return { url: signed.url, expires_at: signed.expiresAt };
    },

    async signedDownload(p, documentId) {
      return db.withTransaction(toActor(p), async (trx) => {
        const row = await findRow(trx, documentId);
        const owner = ownerOfRow(row);
        if (!(await policyOf(owner).canRead(p, owner))) throw problem("forbidden");
        // Access to KYC and policy files is logged (doc 08 access logging); counts, no content.
        await audit(trx, { action: "document.download", entityType: "document", entityId: row.document_id, metadata: { document_type: row.document_type } });
        return this.signedUrl(trx, documentId);
      });
    },

    async setVerification(trx, p, documentId, decision) {
      const row = await findRow(trx, documentId, true);
      const owner = ownerOfRow(row);
      if (!(await policyOf(owner).canVerify(p, owner))) throw problem("forbidden");
      // A failed or missing scan blocks verification (behaviour 3); rejecting stays possible.
      if (decision.status === "verified" && row.virus_scan_status !== "clean") {
        throw problem("scan_not_clean", { status: 409, detail: "The file has not passed the malware scan." });
      }
      if (decision.status === "rejected" && decision.reason.trim() === "") {
        throw problem("validation_failed", { errors: { reason: ["is required"] } });
      }
      const updated = (await trx
        .updateTable("platform.documents")
        .set({
          status: decision.status,
          verified_by_user_id: p.userId,
          verified_at: sql<string>`now()`,
          rejection_reason: decision.status === "rejected" ? decision.reason.trim() : null,
        })
        .where("document_id", "=", row.document_id)
        .returning(COLUMNS)
        .executeTakeFirstOrThrow()) as DocumentRow;
      await audit(trx, {
        action: decision.status === "verified" ? "document.verify" : "document.reject",
        entityType: "document",
        entityId: row.document_id,
        // The reason is free text and may name a person: recorded as changed only.
        fieldChanges: {
          status: { before: row.status, after: updated.status },
          ...(decision.status === "rejected" ? { rejection_reason: "changed" as const } : {}),
        },
        metadata: { document_type: row.document_type },
      });
      return toRef(updated);
    },

    async readUpload(request) {
      if (!request.isMultipart()) throw problem("unsupported_media_type");
      const { file, bytes } = await readFile(request);
      const fields: Record<string, string> = {};
      for (const [name, entry] of Object.entries(file.fields)) {
        const part = Array.isArray(entry) ? entry[0] : entry;
        if (part !== undefined && part.type === "field" && typeof part.value === "string") fields[name] = part.value;
      }
      const upload: Upload & { fields: Record<string, string> } = { bytes, fileName: file.filename, fields };
      if (fields["expires_on"] !== undefined && fields["expires_on"] !== "") upload.expiresOn = fields["expires_on"];
      return upload;
    },

    purger,
    scanQueue,
    rescanQueue,
  };
}

/**
 * The one file of the request. Over the cap the plugin's 413 error passes through, answered as payload_too_large; a body
 * the parser cannot read (no boundary, cut off) has no status of its own and is a bad request, not a fault of the server.
 */
async function readFile(request: FastifyRequest): Promise<{ file: MultipartFile; bytes: Buffer }> {
  try {
    const file = await request.file({ limits: { fileSize: UPLOAD_LIMIT_BYTES, files: 1 } });
    if (file !== undefined) return { file, bytes: await file.toBuffer() };
  } catch (error) {
    if (typeof (error as { statusCode?: unknown }).statusCode === "number") throw error;
    throw problem("bad_request", { detail: "The upload could not be read" });
  }
  throw problem("validation_failed", { errors: { file: ["is required"] } });
}

/**
 * Registers the `multipart/form-data` parser on the app (AP-05 leaves the upload transport to
 * this unit). One file per request, 5 MB, a few short text fields. (confirm: limits of fields)
 */
export async function registerUploadParser(server: FastifyInstance): Promise<void> {
  await server.register(multipart, {
    limits: { fileSize: UPLOAD_LIMIT_BYTES, files: 1, fields: 10, fieldSize: 1024, parts: 11 },
  });
}

