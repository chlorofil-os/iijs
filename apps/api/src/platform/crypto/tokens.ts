// AP-06 crypto: random tokens and OTP codes, and the signed token (specs/16 "## AP-06").
// Session ids and tokens come from the CSPRNG of node:crypto, never from a UUID v7.
import { createHmac, randomBytes, randomInt } from "node:crypto";
import { CryptoError } from "./errors.js";
import { timingSafeEqual } from "./hash.js";

const DEFAULT_TOKEN_BYTES = 32;
/** 128 bit: the least entropy a token hashed with plain SHA-256 may have (doc 05 §0). */
const MIN_TOKEN_BYTES = 16;
/** (confirm: an upper bound so a wrong argument cannot ask for an unbounded buffer; the LLD gives none.) */
const MAX_TOKEN_BYTES = 1024;

const OTP_DIGITS = 6;

/**
 * A random token of `bytes` bytes from the CSPRNG, default 32, never fewer than 16.
 * (confirm: the text form is base64url without padding; the LLD says only `string`.)
 */
export function randomToken(bytes: number = DEFAULT_TOKEN_BYTES): string {
  if (!Number.isInteger(bytes) || bytes < MIN_TOKEN_BYTES || bytes > MAX_TOKEN_BYTES) {
    throw new CryptoError(`randomToken: bytes must be a whole number from ${MIN_TOKEN_BYTES} to ${MAX_TOKEN_BYTES}`);
  }
  return randomBytes(bytes).toString("base64url");
}

/** A 6-digit code from the CSPRNG, leading zeros kept. randomInt has no modulo bias. */
export function randomOtp(): string {
  return randomInt(0, 10 ** OTP_DIGITS).toString().padStart(OTP_DIGITS, "0");
}

/**
 * Result of verifyToken. `expired` is told apart from the other failures because the caller may
 * show it (QUO-03 `expired`); a caller that must not tell them apart treats every `ok: false`
 * the same. (confirm: the LLD names signToken/verifyToken without signatures.)
 */
export type VerifiedToken =
  | { ok: true; payload: string; expiresAt: Date }
  | { ok: false; reason: "malformed" | "bad_signature" | "expired" };

export interface TokenSigner {
  /**
   * Signs `payload` with an expiry inside the token. The payload is readable by anyone who holds
   * the token (it is signed, not encrypted): never put PII in it.
   */
  signToken(payload: string, expiresAt: Date): string;
  /** Checks the signature in constant time, then the expiry against `now` (default: the clock). */
  verifyToken(token: string, now?: Date): VerifiedToken;
}

const TOKEN_PART = /^[A-Za-z0-9_-]+$/;
const EXPIRY_PART = /^[1-9][0-9]{0,11}$/;

/**
 * Token format: `<base64url(payload)>.<expiry, seconds since the epoch>.<base64url(HMAC-SHA-256)>`;
 * the MAC covers the first two parts with the dot between them.
 * (confirm: format, and expiry to the second: a finer expiry is rounded down.)
 */
export function createTokenSigner(signingKey: Uint8Array): TokenSigner {
  const key = Buffer.from(signingKey);

  function mac(signed: string): string {
    return createHmac("sha256", key).update(signed, "utf8").digest("base64url");
  }

  return {
    signToken(payload, expiresAt) {
      const seconds = Math.floor(expiresAt.getTime() / 1000);
      if (!Number.isSafeInteger(seconds) || seconds <= 0 || !EXPIRY_PART.test(String(seconds))) {
        throw new CryptoError("signToken: invalid expiry");
      }
      if (payload === "") throw new CryptoError("signToken: empty payload");
      const signed = `${Buffer.from(payload, "utf8").toString("base64url")}.${seconds}`;
      return `${signed}.${mac(signed)}`;
    },

    verifyToken(token, now = new Date()) {
      const parts = token.split(".");
      const [body, expiry, signature] = parts;
      const wellFormed =
        parts.length === 3 &&
        body !== undefined &&
        expiry !== undefined &&
        signature !== undefined &&
        TOKEN_PART.test(body) &&
        EXPIRY_PART.test(expiry) &&
        TOKEN_PART.test(signature);
      // The MAC is computed and compared for a malformed token too, so a bad token of any kind
      // costs the same work (QUO-03: "the same timing").
      const expected = mac(wellFormed ? `${body}.${expiry}` : "");
      const signatureOk = timingSafeEqual(expected, wellFormed ? signature : "");
      if (!wellFormed) return { ok: false, reason: "malformed" };
      if (!signatureOk) return { ok: false, reason: "bad_signature" };
      const expiresAt = new Date(Number(expiry) * 1000);
      if (now.getTime() >= expiresAt.getTime()) return { ok: false, reason: "expired" };
      return { ok: true, payload: Buffer.from(body, "base64url").toString("utf8"), expiresAt };
    },
  };
}
