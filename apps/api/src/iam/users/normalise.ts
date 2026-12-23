// IAM-01 users, contact normalisation (specs/16 "## IAM-01", behaviour 1; doc 05 §2 `iam.users`).
// Mobile numbers are stored in E.164, e-mail addresses lower-cased, so the unique indexes
// (`uq_users_mobile_number`, `uq_users_email_address_lower`) see one form per contact.
import { randomBytes } from "node:crypto";

/** An Indian mobile number: 10 digits starting with 6 to 9 (behaviour 1). */
const INDIAN_MOBILE = /^[6-9][0-9]{9}$/;
/** The shape the database checks (`ck_users_email_address_shape`), plus a length cap. */
const EMAIL_SHAPE = /^[^@\s]+@[^@\s]+$/;
// (confirm: the RFC 5321 path limit as the cap; the specs give none)
const EMAIL_MAX_LENGTH = 254;

/**
 * `98765 43210`, `+91 98765-43210`, `09876543210`, `919876543210` → `+919876543210`.
 * Undefined when the input is not an Indian mobile number.
 * (confirm: only Indian numbers are accepted, as behaviour 1 gives `^[6-9][0-9]{9}$` only)
 */
export function normaliseMobile(input: string): string | undefined {
  let digits = input.replace(/[\s().-]/g, "");
  if (digits.startsWith("+91")) digits = digits.slice(3);
  else if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return INDIAN_MOBILE.test(digits) ? `+91${digits}` : undefined;
}

/** Trimmed and lower-cased; undefined when it does not look like an address. */
export function normaliseEmail(input: string): string | undefined {
  const value = input.trim().toLowerCase();
  return value.length <= EMAIL_MAX_LENGTH && EMAIL_SHAPE.test(value) ? value : undefined;
}

/**
 * A UUID v7 (RFC 9562): 48-bit Unix milliseconds, version 7, 74 random bits. `user_id` is minted
 * in the app (behaviour 2); the column default `platform.uuid_v7()` is a fallback only.
 */
export function uuidV7(now: number = Date.now()): string {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(now, 0, 6);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
