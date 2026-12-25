/**
 * AP-10 documents: the client of the `pdfprep` sidecar (doc 20 §4, deploy/pdfprep). The sidecar turns a stored
 * PDF, PNG or JPEG into the text of each page (poppler `pdftotext`, or `pdftoppm` and `tesseract` for a page
 * without text) and nothing else: it masks nothing and calls no model. Masking is the caller's (POL-04).
 *
 * One `POST /extract` with the file as the body; the answer is `{pages: [{text}]}`. A file over the cap is not
 * sent, a reply over its cap or of the wrong shape is refused, and the whole call has one deadline.
 * The limits are (confirm), OQ-94.
 */
import { z } from "zod";
import { UPLOAD_LIMIT_BYTES } from "../http/index.js";

/** The largest file sent: the upload cap of AP-10. */
export const PDFPREP_MAX_FILE_BYTES = UPLOAD_LIMIT_BYTES;
/** One deadline over the whole call; the sidecar's own limit per file is shorter (60 s). */
export const PDFPREP_TIMEOUT_MS = 90_000;
/** The largest reply read: text of at most 30 pages. */
export const PDFPREP_MAX_REPLY_BYTES = 2 * 1024 * 1024;
export const PDFPREP_MAX_PAGES = 30;

export type PdfprepMediaType = "application/pdf" | "image/png" | "image/jpeg";

export type PdfprepFailure = "too_large" | "timeout" | "unreachable" | "refused" | "bad_reply";

export class PdfprepError extends Error {
  readonly reason: PdfprepFailure;
  constructor(reason: PdfprepFailure, message: string) {
    super(message);
    this.name = "PdfprepError";
    this.reason = reason;
  }
}

export interface PdfprepPage {
  text: string;
}

export interface Pdfprep {
  /** The text of each page, in page order. Throws a PdfprepError. */
  extract(bytes: Uint8Array, mediaType: PdfprepMediaType, signal?: AbortSignal): Promise<PdfprepPage[]>;
}

const replySchema = z.object({ pages: z.array(z.object({ text: z.string() })).min(1).max(PDFPREP_MAX_PAGES) });

export interface PdfprepOptions {
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export function createPdfprepClient(address: { host: string; port: number }, options: PdfprepOptions = {}): Pdfprep {
  const url = `http://${address.host.includes(":") ? `[${address.host}]` : address.host}:${String(address.port)}/extract`;
  const timeoutMs = options.timeoutMs ?? PDFPREP_TIMEOUT_MS;
  const send = options.fetch ?? fetch;
  return {
    async extract(bytes, mediaType, signal) {
      if (bytes.byteLength === 0) throw new PdfprepError("refused", "the file is empty");
      if (bytes.byteLength > PDFPREP_MAX_FILE_BYTES) throw new PdfprepError("too_large", "the file is over the size cap");
      const deadline = AbortSignal.timeout(timeoutMs);
      const both = signal === undefined ? deadline : AbortSignal.any([deadline, signal]);
      let response: Response;
      try {
        response = await send(url, { method: "POST", body: bytes, headers: { "content-type": mediaType }, redirect: "error", signal: both });
      } catch (error) {
        if (deadline.aborted) throw new PdfprepError("timeout", "the reader did not answer in time");
        if (signal?.aborted === true) throw error;
        throw new PdfprepError("unreachable", "the reader could not be reached");
      }
      try {
        if (!response.ok) throw new PdfprepError("refused", `the reader answered ${String(response.status)}`);
        const declared = Number(response.headers.get("content-length") ?? "0");
        if (declared > PDFPREP_MAX_REPLY_BYTES) throw new PdfprepError("bad_reply", "the reply is over its cap");
        const body = await readCapped(response, PDFPREP_MAX_REPLY_BYTES);
        let json: unknown;
        try {
          json = JSON.parse(body);
        } catch {
          throw new PdfprepError("bad_reply", "the reply is not JSON");
        }
        const parsed = replySchema.safeParse(json);
        if (!parsed.success) throw new PdfprepError("bad_reply", "the reply is not a list of pages");
        return parsed.data.pages;
      } catch (error) {
        await response.body?.cancel().catch(() => undefined);
        if (error instanceof PdfprepError) throw error;
        if (deadline.aborted) throw new PdfprepError("timeout", "the reader did not answer in time");
        if (signal?.aborted === true) throw error;
        throw new PdfprepError("bad_reply", "the reply could not be read");
      }
    },
  };
}

async function readCapped(response: Response, cap: number): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) throw new PdfprepError("bad_reply", "the reply is over its cap");
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
