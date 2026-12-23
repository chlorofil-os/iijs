// AP-05 http, idempotency keys (specs/16 "## AP-05", behaviour 6; doc 06 §1 "Idempotency"):
// the `Idempotency-Key` header is accepted on the creating POSTs (`/quotes`, `/policies`,
// `/payout-batches`) and handed to the handler, which maps it to the natural unique of its
// table (for `POST /quotes` it is the `client_request_id`). There is no table of keys and
// this unit stores nothing.
import type { IncomingHttpHeaders } from "node:http";
import { problem } from "./problem.js";

export const IDEMPOTENCY_KEY_HEADER = "idempotency-key";

// (confirm: the specs give no format for the key in general; the client sends a UUID
// (WEB-02) and `POST /quotes` needs one, which its own handler checks. Here: 1 to 255
// printable ASCII characters without spaces.)
const KEY_FORMAT = /^[\x21-\x7e]{1,255}$/;

/**
 * The key of the request, or undefined when the header is absent: the header is accepted,
 * not required (doc 06 §1). A malformed or repeated header is a 400.
 */
export function readIdempotencyKey(headers: IncomingHttpHeaders): string | undefined {
  const value = headers[IDEMPOTENCY_KEY_HEADER];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !KEY_FORMAT.test(value)) {
    throw problem("bad_request", { detail: "Idempotency-Key is malformed" });
  }
  return value;
}
