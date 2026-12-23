// WEB-02 api-client (specs/19 "## WEB-02" behaviour 4; doc 06 §1): the `Idempotency-Key` of a
// create that must not repeat (`POST /quotes`, `/policies`, `/payout-batches`). One key belongs to
// one logical action: the request mints it once and sends the same key on its step-up retry; a
// caller that retries the action later (a second click after a network failure) passes the key it
// kept, so the server sees one action.

/** The header the key travels in (contract parameter IdempotencyKey). */
export const IDEMPOTENCY_HEADER = "Idempotency-Key";

/** A fresh key: a UUID v4 from the platform's CSPRNG. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

/**
 * The key of one request: `undefined`/`false` → none; `true` → a fresh key; a string → that key
 * (the caller's key of the same logical action).
 */
export function idempotencyKeyFor(idempotent: boolean | string | undefined): string | undefined {
  if (idempotent === undefined || idempotent === false) return undefined;
  if (idempotent === true) return newIdempotencyKey();
  return idempotent;
}
