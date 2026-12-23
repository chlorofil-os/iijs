/**
 * QUO-03 quote-documents (specs/17 "## QUO-03"): the PDF of a saved quote, sharing it, and the
 * public check behind its QR code. The queued job names the quote only; the worker reads the
 * stored snapshot, so no personal data sits in the queue and a re-render prints the same figures.
 */
import { buffer } from "node:stream/consumers";
import { z } from "zod";
import { audit } from "../../platform/audit/index.js";
import { accessFor, actorOf, isStaff, principalOf, type Principal } from "../../platform/authz/index.js";
import type { Crypto } from "../../platform/crypto/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { sniffMediaType, type Documents } from "../../platform/documents/index.js";
import { problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { deadLetterOf, type Jobs, type QueueDef } from "../../platform/jobs/index.js";
import type { Logger } from "../../platform/observability/index.js";
import type { Notify } from "../../platform/notify/index.js";
import type { Pdf } from "../../platform/pdf/index.js";
import { appConfig, qrVerificationEnabled, quoteShareLinks, quoteValidityDays, type Settings } from "../../platform/settings/index.js";
import type { Storage } from "../../platform/storage/index.js";
import { findQuote, quoteId, type PdfStatus, type QuoteDocumentsPort } from "../quotes/index.js";
import { addDays, istDate, printSnapshot } from "./snapshot.js";
import { createSharing } from "./sharing.js";
import { issueVerifyToken, readVerifyToken, type VerifyCrypto } from "./verify.js";

export { shareLinksPurger } from "./sharing.js";

/** The page of the web app that a QR code opens. */
export const VERIFY_PATH = "/quotes/verify";
const RENDER_RETRY_LIMIT = 3;

/** `limitVerify` counts one public check of an address and gives the seconds to wait when it made too many. */
export interface QuoteDocumentsDeps {
  db: Database;
  jobs: Jobs;
  documents: Documents;
  storage: Pick<Storage, "store">;
  pdf: Pick<Pdf, "render">;
  settings: Settings;
  notify: Notify;
  crypto: VerifyCrypto & Pick<Crypto, "randomToken" | "sha256">;
  publicOrigin: string;
  limitVerify(ip: string): Promise<number | undefined>;
}

const jobSchema = z.object({ quoteId: z.uuid() }).strict();
export type QuotePdfJob = z.output<typeof jobSchema>;

export interface QuoteDocuments extends QuoteDocumentsPort {
  readonly queue: QueueDef<QuotePdfJob>;
  readonly routes: Route[];
}

const indianDate = new Intl.DateTimeFormat("en-IN", { dateStyle: "long", timeZone: "Asia/Kolkata" });
const expiresOn = (instant: string): string => indianDate.format(new Date(instant));
const shareDays = z.number().int().min(1).max(365).optional();
const shareBody = z.discriminatedUnion("channel", [
  z.strictObject({ channel: z.literal("whatsapp"), to: z.string().regex(/^[6-9]\d{9}$/), expires_in_days: shareDays }),
  z.strictObject({ channel: z.literal("email"), to: z.string().max(254).email(), expires_in_days: shareDays }),
  z.strictObject({ channel: z.literal("link"), expires_in_days: shareDays }),
]);

/**
 * An insurer's logo as a data URL, since the page may load nothing. One that cannot be read is left
 * out with a warning: the insurer's name is printed anyway, and a quote must not fail for a picture.
 */
async function logoDataUrl(storage: Pick<Storage, "store">, log: Logger, objectKey: string): Promise<string | undefined> {
  try {
    const bytes = await buffer(await storage.store.get(objectKey));
    const mediaType = sniffMediaType(bytes);
    return mediaType === "image/png" || mediaType === "image/jpeg" ? `data:${mediaType};base64,${bytes.toString("base64")}` : undefined;
  } catch (error) {
    log.warn("insurer logo not read; the quote is printed without it", { error });
    return undefined;
  }
}

/**
 * Builds the unit in both process roles, before `jobs.start()`: the web node queues, the worker renders.
 * The owner policy lets every read through, since row level security has already hidden what the caller
 * may not see. `openPdf` gives the document a caller may open, or undefined while it is rendered, and
 * queues the render again when no job is left.
 */
export function createQuoteDocuments(deps: QuoteDocumentsDeps): QuoteDocuments {
  const { db, jobs, documents, storage, pdf, settings, notify, crypto } = deps;
  const sharing = createSharing(crypto, deps.publicOrigin);

  documents.registerOwnerPolicy("quote", {
    canUpload: async () => false,
    canRead: async () => true,
    canVerify: async () => false,
  });

  const queue = jobs.defineQueue<QuotePdfJob>({
    name: "quotes.pdf",
    schema: jobSchema,
    retryLimit: RENDER_RETRY_LIMIT,
    retryBackoff: true,
    exclusive: true,
    deadLetter: deadLetterOf("quotes.pdf"),
    async handler(job, ctx) {
      const owner = { quoteId: job.quoteId };
      const brand = await settings.getSetting(appConfig);
      const validityDays = await settings.getSetting(quoteValidityDays);
      const withCode = await settings.getSetting(qrVerificationEnabled);
      const prepared = await ctx.withTransaction(async (tx) => {
        if (await documents.current(tx, owner, "pdf")) return undefined;
        const quote = await findQuote(tx, job.quoteId, { anyOwner: true });
        if (!quote) throw new Error("the quote of a PDF job does not exist");
        const validUntil = addDays(quote.pricing_on, validityDays);
        const link = new URL(VERIFY_PATH, deps.publicOrigin);
        link.searchParams.set("t", issueVerifyToken(crypto, job.quoteId, validUntil));
        const data = await printSnapshot(tx, quote, { brand, validUntil, readLogo: (objectKey) => logoDataUrl(storage, ctx.logger, objectKey), ...(withCode ? { verificationUrl: link.href } : {}) });
        return { data, requestedBy: quote.owner_user_id };
      });
      if (prepared === undefined) return;
      const bytes = await pdf.render({ template: "quote", data: prepared.data, locale: "en" });
      await ctx.withTransaction(async (tx) => {
        if (await documents.current(tx, owner, "pdf")) return;
        await documents.storeGenerated(tx, owner, "pdf", { bytes, mediaType: "application/pdf" }, prepared.requestedBy);
        await audit(tx, { action: "quote_pdf_rendered", entityType: "quote", entityId: job.quoteId, metadata: { size_bytes: bytes.byteLength } });
      });
    },
  });

  async function requestPdf(tx: Db, key: string): Promise<void> {
    await jobs.enqueue(tx, queue, { quoteId: key }, { singletonKey: key });
  }

  async function pdfStatus(tx: Db, key: string): Promise<PdfStatus> {
    if (await documents.current(tx, { quoteId: key }, "pdf")) return "ready";
    return (await jobs.latestState(tx, queue, key)) === "failed" ? "failed" : "pending";
  }

  async function openPdf(tx: Db, principal: Principal, key: string): Promise<string | undefined> {
    const quote = await findQuote(tx, key, isStaff(principal) ? { anyOwner: true } : { ownerUserId: principal.userId });
    if (!quote) throw problem("not_found");
    const file = await documents.current(tx, { quoteId: key }, "pdf");
    if (file) return file.document_id;
    const state = await jobs.latestState(tx, queue, key);
    if (state === "failed") {
      throw problem("pdf_failed", { status: 409, detail: "The PDF could not be made. Save the quote again, or contact support." });
    }
    if (state !== "pending") await requestPdf(tx, key);
    return undefined;
  }

  async function sharedBy(tx: Db, principal: Principal, value: string | undefined): Promise<string> {
    const key = quoteId(value);
    if (!(await findQuote(tx, key, isStaff(principal) ? { anyOwner: true } : { ownerUserId: principal.userId }))) throw problem("not_found");
    return key;
  }

  const routes: Route[] = [
    route({ method: "GET", path: "/quotes/:id/pdf", access: accessFor("GET", "/quotes/:id/pdf"),
      handler: async ({ request, params, reply }) => {
        const principal = principalOf(request);
        const key = quoteId(params["id"]);
        const file = await db.withTransaction(actorOf(request), (tx) => openPdf(tx, principal, key));
        void reply.header("Cache-Control", "private, no-store");
        if (file === undefined) {
          void reply.code(202).header("Retry-After", "2");
          return { status: "rendering" };
        }
        return documents.signedDownload(principal, file);
      } }),
    route({ method: "POST", path: "/quotes/:id/share", access: accessFor("POST", "/quotes/:id/share"), body: shareBody,
      handler: async ({ request, params, body, reply }) => {
        const key = quoteId(params["id"]);
        const principal = principalOf(request);
        const file = await db.withTransaction(actorOf(request), (tx) => openPdf(tx, principal, key));
        if (file === undefined) throw problem("pdf_pending", { status: 409, detail: "The PDF is still rendering." });
        const limits = await settings.getSetting(quoteShareLinks);
        const { url, expiresAt } = await db.withTransaction(actorOf(request), async (tx) => {
          const link = await sharing.create(tx, { quoteId: key, userId: principal.userId, channel: body.channel, days: body.expires_in_days }, limits);
          await audit(tx, { action: "quote_shared", entityType: "quote", entityId: key, metadata: { channel: body.channel, expires_at: link.expiresAt } });
          return link;
        });
        void reply.header("Cache-Control", "private, no-store");
        if (body.channel === "email") {
          await notify.sendEmail(body.to, "quote_share", { url, until: expiresOn(expiresAt) });
          return { sent: true, expires_at: expiresAt };
        }
        if (body.channel === "link") return { url, expires_at: expiresAt };
        return { deep_link: `https://wa.me/91${body.to}?text=${encodeURIComponent(url)}`, expires_at: expiresAt };
      } }),
    route({ method: "GET", path: "/quotes/:id/shares", access: accessFor("GET", "/quotes/:id/shares"),
      handler: async ({ request, params, reply }) => {
        const limits = await settings.getSetting(quoteShareLinks);
        void reply.header("Cache-Control", "private, no-store");
        return db.withTransaction(actorOf(request), async (tx) => ({ data: await sharing.live(tx, await sharedBy(tx, principalOf(request), params["id"]), limits), limits }));
      } }),
    route({ method: "DELETE", path: "/quotes/:id/shares/:share", access: accessFor("DELETE", "/quotes/:id/shares/:share"),
      handler: ({ request, params }) => db.withTransaction(actorOf(request), async (tx) => {
        const key = await sharedBy(tx, principalOf(request), params["id"]);
        const share = quoteId(params["share"]);
        if (!(await sharing.revoke(tx, key, share))) throw problem("not_found");
        await audit(tx, { action: "quote_share_withdrawn", entityType: "quote", entityId: key, metadata: { share_link_id: share } });
        return undefined;
      }) }),
    route({ method: "POST", path: "/quotes/shared/open", access: accessFor("POST", "/quotes/shared/open"), body: z.strictObject({ token: z.string().min(1).max(200) }),
      handler: async ({ request, body, reply }) => {
        void reply.header("Cache-Control", "no-store");
        const wait = await deps.limitVerify(request.ip);
        if (wait !== undefined) throw problem("too_many_attempts", { retryAfterSeconds: Math.max(1, wait) });
        const limits = await settings.getSetting(quoteShareLinks);
        const file = await db.withTransaction({ kind: "system" }, async (tx) => {
          const link = await sharing.open(tx, body.token, limits);
          const quote = link && await findQuote(tx, link.quoteId, { anyOwner: true });
          const found = quote?.hidden_at === null ? await documents.current(tx, { quoteId: quote.quote_id }, "pdf") : null;
          if (link === undefined || !found) return undefined;
          await audit(tx, { action: "quote_share_opened", entityType: "quote", entityId: link.quoteId, metadata: { share_link_id: link.shareLinkId } });
          return documents.signedUrl(tx, found.document_id);
        });
        if (file === undefined) throw problem("link_expired", { status: 410, detail: "This link has expired or was withdrawn. Ask for a new one." });
        return file;
      } }),
    route({ method: "GET", path: "/quotes/verify", access: accessFor("GET", "/quotes/verify"),
      query: z.object({ t: z.string().min(1).max(1000) }),
      handler: async ({ request, query, reply }) => {
        if (!(await settings.getSetting(qrVerificationEnabled))) throw problem("not_found");
        const wait = await deps.limitVerify(request.ip);
        if (wait !== undefined) throw problem("too_many_attempts", { retryAfterSeconds: Math.max(1, wait) });
        void reply.header("Cache-Control", "no-store");
        const named = readVerifyToken(crypto, query.t);
        const quote = named && await db.withTransaction({ kind: "system" }, (tx) => findQuote(tx, named.quoteId, { anyOwner: true }));
        if (!quote || !named) return { valid: false };
        return {
          valid: true,
          expired: istDate(new Date()) > named.validUntil,
          quote_date: istDate(quote.created_at),
          valid_until: named.validUntil,
          vehicle_class: quote.vehicle_class_code,
          rate_card_checksum: quote.rate_card_checksum,
          final_premium: quote.final_premium_amount,
        };
      } }),
  ];

  return { queue, routes, requestPdf, pdfStatus, endSharing: sharing.revokeAll };
}
