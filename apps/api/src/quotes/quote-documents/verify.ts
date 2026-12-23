/** QUO-03: the token behind a quote's QR code (OQ-33). It names the quote and the validity printed on the PDF. */
import type { Crypto } from "../../platform/crypto/index.js";

/** How long after the validity date a printed code still answers, as `expired`. */
const READABLE_YEARS = 10;
const PAYLOAD = /^quote:([0-9a-f-]{36}):(\d{4}-\d{2}-\d{2})$/;

export type VerifyCrypto = Pick<Crypto, "signToken" | "verifyToken">;

/** Signed and readable by its holder: an id and a date, no personal data. */
export function issueVerifyToken(crypto: VerifyCrypto, quoteId: string, validUntil: string): string {
  const readableUntil = new Date(`${validUntil}T00:00:00Z`);
  readableUntil.setUTCFullYear(readableUntil.getUTCFullYear() + READABLE_YEARS);
  return crypto.signToken(`quote:${quoteId}:${validUntil}`, readableUntil);
}

/** The quote and validity a token names; undefined for anything this server did not sign for a quote. */
export function readVerifyToken(crypto: VerifyCrypto, token: string): { quoteId: string; validUntil: string } | undefined {
  const verified = crypto.verifyToken(token);
  const [, quoteId, validUntil] = (verified.ok ? PAYLOAD.exec(verified.payload) : null) ?? [];
  return quoteId === undefined || validUntil === undefined ? undefined : { quoteId, validUntil };
}
