/**
 * POL-04 policy-extraction, the model step (specs/18 "## POL-04" behaviours 3 to 6).
 *
 *  - `createDocumentPreparer` is the AP-19 `prepareDocument` gate AP-00 wires: it answers only for this unit's
 *    purpose and only while AI-1 is approved (the flags), sends the stored file to the `pdfprep` sidecar for the
 *    text of each page, masks that text here (masking.ts), and returns text parts only. A page image or the file
 *    itself never reaches the model. A failed read or a failed masking throws, so AP-19 sends nothing.
 *  - `runExtraction` asks AP-19 for the structured output and turns it into the draft (draft-schema.ts).
 * Logs hold counts and reasons, never a field value or a line of the text.
 */
import { PDFPREP_MAX_PAGES } from "../../platform/documents/index.js";
import type { Pdfprep, PdfprepMediaType } from "../../platform/documents/index.js";
import { LlmLimitExceeded, LlmUnavailable } from "../../platform/llm/index.js";
import type { DocumentInput, DocumentPart, ExtractionResult, Llm } from "../../platform/llm/index.js";
import type { Logger } from "../../platform/observability/index.js";
import { modelSchema, toDraft } from "./draft-schema.js";
import type { BookingDraft, ModelOutput } from "./draft-schema.js";
import { MaskingError, maskDocumentText } from "./masking.js";
import type { MaskCounts } from "./masking.js";
import { EXTRACTION_INSTRUCTIONS, EXTRACTION_MAX_OUTPUT_TOKENS, EXTRACTION_PURPOSE } from "./prompt.js";

/** Characters of masked text kept per page and in all; the rest is cut with a note. (confirm, OQ-94) */
const PAGE_CHARS = 20_000;
const TOTAL_CHARS = 120_000;

export type DocumentPreparer = (input: DocumentInput, destination: string) => Promise<DocumentPart[] | null>;

export interface PreparerDeps {
  reader: Pdfprep;
  /** AI-1 is approved: both flags on (read outside any transaction). */
  approved: () => Promise<boolean>;
  log: Logger;
}

export function createDocumentPreparer({ reader, approved, log }: PreparerDeps): DocumentPreparer {
  return async (input) => {
    if (input.purpose !== EXTRACTION_PURPOSE || !(await approved())) return null;
    const parts: DocumentPart[] = [];
    const counts: MaskCounts = { aadhaar: 0, pan: 0, ifsc: 0, account: 0, nominee: 0 };
    let pages = 0;
    let total = 0;
    const add = (text: string, label: string): void => {
      const masked = maskDocumentText(text);
      for (const key of Object.keys(counts) as (keyof MaskCounts)[]) counts[key] += masked.counts[key];
      let kept = masked.text.length > PAGE_CHARS ? `${masked.text.slice(0, PAGE_CHARS)}\n[cut]` : masked.text;
      if (total + kept.length > TOTAL_CHARS) kept = `${kept.slice(0, Math.max(0, TOTAL_CHARS - total))}\n[cut]`;
      total += kept.length;
      if (kept.trim() !== "") parts.push({ kind: "text", text: `${label}\n${kept}` });
    };
    for (const part of input.parts) {
      if (part.kind === "text") {
        add(part.text, "Note:");
        continue;
      }
      const mediaType: string = part.kind === "pdf" ? "application/pdf" : part.mediaType;
      if (mediaType !== "application/pdf" && mediaType !== "image/png" && mediaType !== "image/jpeg") throw new MaskingError("a file of this type is not read");
      const read = await reader.extract(Buffer.from(part.base64, "base64"), mediaType as PdfprepMediaType, input.signal);
      for (const page of read) {
        pages += 1;
        add(page.text, `Page ${String(pages)}:`);
      }
    }
    if (!parts.some((part) => part.kind === "text" && part.text.replace(/^(?:Page \d+|Note):\n/, "").trim() !== "")) throw new MaskingError("the file holds no readable text");
    log.info("policy document prepared", { pages, chars: total, masked_identifiers: Object.values(counts).reduce((sum, count) => sum + count, 0) });
    return parts;
  };
}

export type ExtractionOutcome =
  | { ok: true; draft: BookingDraft }
  | { ok: false; code: "extraction_failed" | "feature_disabled"; reason: string };

export interface RunExtraction {
  llm: Pick<Llm, "extractStructured">;
  file: { bytes: Uint8Array; mediaType: string };
  userId: string;
  insurerSlug: (name: string) => Promise<string | null>;
  signal?: AbortSignal;
}

export async function runExtraction({ llm, file, userId, insurerSlug, signal }: RunExtraction): Promise<ExtractionOutcome> {
  const base64 = Buffer.from(file.bytes).toString("base64");
  const part: DocumentPart = file.mediaType === "application/pdf" ? { kind: "pdf", base64 }
    : { kind: "image", mediaType: file.mediaType === "image/png" ? "image/png" : "image/jpeg", base64 };
  let result: ExtractionResult<ModelOutput>;
  try {
    result = await llm.extractStructured(modelSchema, {
      purpose: EXTRACTION_PURPOSE, instructions: EXTRACTION_INSTRUCTIONS, parts: [part], userId,
      maxOutputTokens: EXTRACTION_MAX_OUTPUT_TOKENS, previews: false, ...(signal === undefined ? {} : { signal }),
    }, "capable");
  } catch (error) {
    if (error instanceof LlmUnavailable) {
      const off = error.reason === "disabled" || error.reason === "document_processing_denied";
      return { ok: false, code: off ? "feature_disabled" : "extraction_failed", reason: error.reason };
    }
    if (error instanceof LlmLimitExceeded) return { ok: false, code: "extraction_failed", reason: error.cap };
    throw error;
  }
  if (!result.ok && result.reason !== "schema_invalid") return { ok: false, code: "extraction_failed", reason: result.reason };
  const draft = await toDraft({ output: result.ok ? result.value : null, confidence: result.ok ? result.confidence : {}, pageCount: PDFPREP_MAX_PAGES, insurerSlug });
  if (!result.ok) draft.warnings.unshift("The model's answer did not match the draft: every field is left empty.");
  return { ok: true, draft };
}
