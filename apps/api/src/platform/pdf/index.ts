// AP-14 pdf: public interface (specs/16 "## AP-14"). Renders quote, statement and invoice PDFs
// from stored snapshots: `enqueueRender(trx, job)` and the queue `pdf.render`.
//
//  - The job carries the immutable snapshot and nothing else is looked up, so a re-render is
//    identical (behaviour 2). Snapshots hold no personal data beyond what the document prints;
//    quote PII stays in `quotes.subjects` (confirm: the AP-08 rule "payloads carry ids and
//    non-PII facts only" against the LLD's `data` in the job).
//  - A payload whose snapshot does not match its template's schema goes to the dead-letter
//    queue at once (AP-08); a render failure is retried, then dead-lettered; the document stays
//    not ready and the requester keeps getting `202` (behaviour 4, "Errors").
//  - Output goes to AP-10 `storeGenerated` as a new version, as the system actor.
//
// Built by AP-00 (`createPdf`), like AP-08. (confirm: factory shape)
import { z } from "zod";
import type { Config } from "../config/index.js";
import type { Db } from "../db/index.js";
import type { Documents, GeneratedDocumentType, Owner } from "../documents/index.js";
import { deadLetterOf } from "../jobs/index.js";
import type { Jobs, QueueDef } from "../jobs/index.js";
import { logger as rootLogger } from "../observability/index.js";
import type { Logger } from "../observability/index.js";
import { invoiceSnapshotSchema, renderInvoice } from "./templates/invoice.js";
import { quoteSnapshotSchema, renderQuote } from "./templates/quote.js";
import { renderStatement, statementSnapshotSchema } from "./templates/statement.js";
import { createChromiumRenderer } from "./worker.js";
import type { PdfRenderer } from "./worker.js";

export { amountInWords, formatAmount, formatDate, formatPercent, formatRupees } from "./format.js";
export { invoiceSnapshotSchema } from "./templates/invoice.js";
export type { InvoiceSnapshot } from "./templates/invoice.js";
export { quoteSnapshotSchema } from "./templates/quote.js";
export type { QuoteSnapshot } from "./templates/quote.js";
export { statementSnapshotSchema } from "./templates/statement.js";
export type { StatementSnapshot } from "./templates/statement.js";
export { PdfRenderError, createChromiumRenderer } from "./worker.js";
export type { PdfRenderer } from "./worker.js";

export type PdfTemplate = "quote" | "statement" | "invoice";

/** The LLD's RenderJob, plus the user who asked (AP-10 `uploaded_by_user_id`). */
export interface RenderJob {
  template: PdfTemplate;
  owner: Owner;
  documentType: GeneratedDocumentType;
  /** The immutable snapshot, no live lookups. Validated against the template's schema. */
  data: unknown;
  /** BCP 47; `en` until more locales are active. */
  locale: string;
  requestedByUserId: string;
}

/** The unit. `render` draws at once inside the caller's own job (QUO-03) and rejects with PdfRenderError. */
export interface Pdf {
  /** Queues a render; with `trx` it exists only if the caller commits. Resolves to the job id. */
  enqueueRender(trx: Db | null, job: RenderJob): Promise<string | null>;
  render(job: Pick<RenderJob, "template" | "data" | "locale">): Promise<Uint8Array>;
  /** The HTML of a job (for previews and checks); throws when the snapshot does not match. */
  renderHtml(job: Pick<RenderJob, "template" | "data" | "locale">): string;
  readonly queue: QueueDef<RenderJob>;
  /** Closes the browser (AP-00 stop). */
  close(): Promise<void>;
}

export interface PdfDeps {
  config: Config;
  jobs: Jobs;
  documents: Documents;
  /** Replaced in tests; Chromium otherwise. */
  renderer?: PdfRenderer;
  log?: Logger;
}

const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const locale = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/);
const ownerSchema = z.union([
  z.object({ partnerId: UUID }).strict(),
  z.object({ policyId: UUID }).strict(),
  z.object({ quoteId: UUID }).strict(),
  z.object({ batchId: UUID }).strict(),
]);

// One branch per template: the owner kind and document type are fixed by the template.
const jobSchema = z.discriminatedUnion("template", [
  z
    .object({
      template: z.literal("quote"),
      owner: z.object({ quoteId: UUID }).strict(),
      documentType: z.literal("pdf"),
      data: quoteSnapshotSchema,
      locale,
      requestedByUserId: UUID,
    })
    .strict(),
  z
    .object({
      template: z.literal("statement"),
      owner: z.object({ batchId: UUID }).strict(),
      documentType: z.literal("statement"),
      data: statementSnapshotSchema,
      locale,
      requestedByUserId: UUID,
    })
    .strict(),
  z
    .object({
      template: z.literal("invoice"),
      owner: z.object({ batchId: UUID }).strict(),
      documentType: z.literal("invoice"),
      data: invoiceSnapshotSchema,
      locale,
      requestedByUserId: UUID,
    })
    .strict(),
]);

/** Retries of a render. (confirm: AP-08 gives no per-queue values) */
const RENDER_RETRY_LIMIT = 3;

function html(template: PdfTemplate, data: unknown, lang: string): string {
  switch (template) {
    case "quote":
      return renderQuote(quoteSnapshotSchema.parse(data), lang);
    case "statement":
      return renderStatement(statementSnapshotSchema.parse(data), lang);
    case "invoice":
      return renderInvoice(invoiceSnapshotSchema.parse(data), lang);
  }
}

export function createPdf(deps: PdfDeps): Pdf {
  const { jobs, documents } = deps;
  const log = (deps.log ?? rootLogger).child({ unit: "pdf" });
  let renderer: PdfRenderer | undefined = deps.renderer;
  const rendererOf = (): PdfRenderer => (renderer ??= createChromiumRenderer(deps.config.pdf, log));

  const queue = jobs.defineQueue<RenderJob>({
    name: "pdf.render",
    schema: jobSchema as unknown as z.ZodType<RenderJob>,
    retryLimit: RENDER_RETRY_LIMIT,
    retryBackoff: true,
    deadLetter: deadLetterOf("pdf.render"),
    async handler(job, ctx) {
      const started = Date.now();
      const bytes = await rendererOf().render(html(job.template, job.data, job.locale));
      const stored = await ctx.withTransaction((trx) =>
        documents.storeGenerated(trx, job.owner, job.documentType, { bytes, mediaType: "application/pdf" }, job.requestedByUserId),
      );
      ctx.logger.info("pdf rendered", {
        template: job.template,
        document_id: stored.document_id,
        version_number: stored.version_number,
        size_bytes: bytes.byteLength,
        duration_ms: Date.now() - started,
      });
    },
  });

  return {
    async enqueueRender(trx, job) {
      ownerSchema.parse(job.owner);
      return jobs.enqueue(trx, queue, job);
    },
    render(job) {
      return rendererOf().render(html(job.template, job.data, job.locale));
    },
    renderHtml(job) {
      return html(job.template, job.data, job.locale);
    },
    queue,
    async close() {
      if (renderer !== undefined) await renderer.close();
    },
  };
}
