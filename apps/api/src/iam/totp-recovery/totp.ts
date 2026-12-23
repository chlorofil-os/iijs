/**
 * IAM-08 totp-recovery, the algorithm: RFC 6238 over HMAC-SHA-1 with 30-second steps and six
 * digits, one step of drift either way, and the `otpauth://` address an authenticator app scans.
 */
import { createHmac, randomBytes } from "node:crypto";

export const TOTP_STEP_SECONDS = 30;
const DRIFT_STEPS = 1;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** A 160-bit secret in base32. */
export function newTotpSecret(): string {
  return [...randomBytes(32)].map((byte) => BASE32[byte & 31]).join("");
}

function decodeBase32(secret: string): Buffer {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of secret) {
    buffer = ((buffer << 5) | BASE32.indexOf(char)) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

export function totpCode(secret: string, counter: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", decodeBase32(secret)).update(message).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0xf;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

export function totpCounter(now: Date = new Date()): number {
  return Math.floor(now.getTime() / 1000 / TOTP_STEP_SECONDS);
}

/** The newest counter around `now` whose code is `code`; undefined when none is. */
export function matchTotp(secret: string, code: string, equal: (a: string, b: string) => boolean, now?: Date): number | undefined {
  const current = totpCounter(now);
  let matched: number | undefined;
  for (let counter = current - DRIFT_STEPS; counter <= current + DRIFT_STEPS; counter += 1) {
    if (equal(totpCode(secret, counter), code)) matched = counter;
  }
  return matched;
}

export function otpauthUri(input: { secret: string; issuer: string; account: string }): string {
  const issuer = input.issuer.replaceAll(":", " ");
  const query = [
    ["secret", input.secret],
    ["issuer", issuer],
    ["algorithm", "SHA1"],
    ["digits", "6"],
    ["period", String(TOTP_STEP_SECONDS)],
  ].map(([name, value]) => `${String(name)}=${encodeURIComponent(value ?? "")}`);
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(input.account)}?${query.join("&")}`;
}
