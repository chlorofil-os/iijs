// AP-06 crypto: SHA-256, the peppered HMAC and the constant-time compare (specs/16 "## AP-06").
// Which one a `*_hash` column takes (doc 05 §0, LLD behaviour 1):
//  - sha256: session, refresh, magic-link and invite tokens (at least 128 bits of entropy);
//  - hmac:   OTP codes, recovery codes, contact targets (target_hash), throttle keys, PAN (pan_hash).
// Both return lowercase hex, 64 characters (the comment on partners.kyc.pan_hash).
import { createHash, createHmac, randomBytes, timingSafeEqual as nodeTimingSafeEqual } from "node:crypto";
import { CryptoError } from "./errors.js";

/** SHA-256 of the value (a string is taken as UTF-8), hex. Only for values with >= 128 bits of entropy. */
export function sha256(value: string | Uint8Array): string {
  const hash = createHash("sha256");
  if (typeof value === "string") hash.update(value, "utf8");
  else hash.update(value);
  return hash.digest("hex");
}

/**
 * Domain labels of the two keys taken from the server pepper. The config carries one secret for
 * keyed hashing (the pepper), so the `*_hash` key and the signToken key are each
 * HMAC-SHA-256(pepper, label): a signed token can never be read as a column hash or the reverse.
 * (confirm: derivation and labels. Changing a label or the pepper invalidates every stored HMAC
 * hash, so these are fixed from the first release. The dual-pepper rotation window of doc 20 §6
 * needs a second pepper in AP-01 config, which has none today.)
 */
const HASH_KEY_LABEL = "calc-v2/ap-06/hash/v1";
const SIGN_KEY_LABEL = "calc-v2/ap-06/sign-token/v1";

export interface DerivedKeys {
  hashKey: Buffer;
  signKey: Buffer;
}

export function deriveKeys(pepper: string): DerivedKeys {
  if (pepper === "") throw new CryptoError("pepper is empty");
  const derive = (label: string): Buffer => createHmac("sha256", Buffer.from(pepper, "utf8")).update(label, "utf8").digest();
  return { hashKey: derive(HASH_KEY_LABEL), signKey: derive(SIGN_KEY_LABEL) };
}

/** HMAC-SHA-256 of the UTF-8 value under the given key, hex. */
export function hmacSha256(key: Uint8Array, value: string): string {
  return createHmac("sha256", key).update(value, "utf8").digest("hex");
}

/**
 * Per-process key of timingSafeEqual. Both inputs are reduced to a 32-byte MAC before the
 * compare, so the compare time depends neither on where the strings differ nor on their lengths.
 */
const COMPARE_KEY = randomBytes(32);

/** Constant-time equality of two secrets (LLD behaviour 4). Strings of different length are unequal, without throwing. */
export function timingSafeEqual(a: string, b: string): boolean {
  const left = createHmac("sha256", COMPARE_KEY).update(a, "utf8").digest();
  const right = createHmac("sha256", COMPARE_KEY).update(b, "utf8").digest();
  return nodeTimingSafeEqual(left, right);
}
