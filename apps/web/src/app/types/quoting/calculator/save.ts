// WEB-05 quoting (specs/19 "## WEB-05" behaviour 4, 7, 11; ADR-05): the view-level, async part
// of a quote: Get Quotation (`POST /quotes`, which re-runs the engine on the server and stores the
// record), the PDF link (`GET /quotes/{id}/pdf`) and sharing it. Everything goes through WEB-02.
import type { QuoteCreateRequest, QuotePdfLink, QuoteResponse } from "@calc-v2/domain-types";
import { api } from "../../../api-client";
import { type QuoteDraft, requestOf } from "../quote/calc";
import { getBundle } from "../../../tariff-cache";
import { explicitRounding } from "../access";

/**
 * The id of the workspace the card is in: the one the card URL names.
 * (confirm: the card URL `#/w/<ws>/c/<id>` always has it, as the framework is always
 * multi-workspace (decision 250); the framework does not export its hash parser. Since 0.7.0
 * a view also gets `ctx.workspaceId` (decision 299, doc 13 N10); Get Quotation does not use it.)
 */
function workspaceId(): string {
  const match = /^#\/w\/([^/]+)/.exec(window.location.hash);
  if (match?.[1] === undefined) return NIL_UUID;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return NIL_UUID;
  }
}

const NIL_UUID = "00000000-0000-0000-0000-000000000000";
const INSURED_NAME = /^[A-Za-z][A-Za-z .-]*$/;
const REG_NO = /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/;
const BH_SERIES = /^\d{2}BH\d{4}[A-Z]{1,2}$/;

/** The vehicle number as typed, upper-cased and without spaces (quote-flow-rules §3). */
export const normaliseRegNo = (text: string): string => text.toUpperCase().replace(/[\s-]+/g, "");

/** Whether the insured name is acceptable (letters, spaces, hyphen, full stop); empty is. */
export const isInsuredName = (text: string): boolean => text.trim() === "" || INSURED_NAME.test(text.trim());

/** Whether a normalised vehicle number is acceptable; empty is. */
export const isRegNo = (text: string): boolean => text === "" || REG_NO.test(text) || BH_SERIES.test(text);

export interface SaveArgs {
  readonly draft: QuoteDraft;
  readonly cardId: string;
  /** One key per logical action: the same on a retry of this save (WEB-02 behaviour 4). */
  readonly key: string;
  readonly insuredName?: string;
  readonly vehicleNo?: string;
  readonly asOf?: string;
}

/**
 * `POST /quotes`: the server recalculates and saves. `client_request_id` is the action's key, so
 * a repeat returns the quote already saved (`200`). Rejects with the ProblemError of WEB-02;
 * `422` carries field errors under the request's field paths.
 */
export async function saveQuote(args: SaveArgs): Promise<QuoteResponse> {
  const request = requestOf(args.draft, getBundle(args.draft.insurerId));
  // Only a tariff or super admin sends an explicit rounding; the server refuses it from others.
  const rounding = explicitRounding(args.draft.rounding);
  const body: QuoteCreateRequest = {
    vehicle_class: request.vehicle_class,
    ...(rounding ? { rounding } : {}),
    policy_variant: request.policy_variant,
    ...(request.insurer_id === undefined ? {} : { insurer_id: request.insurer_id }),
    ...(args.asOf === undefined ? {} : { as_of: args.asOf }),
    inputs: request.inputs as QuoteCreateRequest["inputs"],
    client_request_id: args.key,
    source_workspace_id: workspaceId(),
    source_card_id: args.cardId,
    ...(args.insuredName === undefined || args.insuredName.trim() === "" ? {} : { insured_name: args.insuredName.trim() }),
    ...(args.vehicleNo === undefined || args.vehicleNo === "" ? {} : { vehicle_no: args.vehicleNo }),
  };
  const response = await api.post("/quotes", body, { idempotent: args.key });
  return response.data;
}

/** The PDF of a saved quote: its signed link, or `rendering` while the server makes it (`202`). */
export async function pdfLink(quoteId: string): Promise<QuotePdfLink | "rendering"> {
  const response = await api.get("/quotes/{id}/pdf", { params: { id: quoteId } });
  if (response.status === 202 || response.data === undefined) return "rendering";
  return response.data;
}

/** Shares a signed link with the system share sheet; false when the device has none or the user cancelled. */
export async function shareLink(title: string, url: string): Promise<boolean> {
  if (typeof navigator.share !== "function") return false;
  try {
    await navigator.share({ title, url });
    return true;
  } catch {
    return false;
  }
}

/** The links of a quote that work now, and how long a link may last. */
export async function shareLinks(quoteId: string, signal?: AbortSignal) {
  return (await api.get("/quotes/{id}/shares", { params: { id: quoteId }, ...(signal ? { signal } : {}) })).data;
}
export type ShareLinkRow = Awaited<ReturnType<typeof shareLinks>>["data"][number];

export async function withdrawShare(quoteId: string, share: string): Promise<void> {
  await api.del("/quotes/{id}/shares/{share}", { params: { id: quoteId, share } });
}

/** `POST /quotes/{id}/share`: WhatsApp gives a deep link to open, e-mail is sent by the server, `link` gives the link itself. */
export async function shareQuote(quoteId: string, channel: "whatsapp" | "email" | "link", days: number, to?: string) {
  const response = await api.post("/quotes/{id}/share", { channel, expires_in_days: days, ...(to === undefined ? {} : { to }) }, { params: { id: quoteId } });
  return response.data;
}
