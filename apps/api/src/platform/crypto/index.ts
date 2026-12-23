// AP-06 crypto: public interface (specs/16 "## AP-06"). The single implementation of every
// secret-handling primitive (doc 05 §0): no other unit calls node:crypto for these.
//
// The LLD gives free functions, but hmac, encryptField, decryptField, signToken and verifyToken
// need the pepper and the key-encryption key, and no unit reads the environment (AP-01). So the
// composition root builds one Crypto from the config, as it does for AP-02 `createDb`, and hands
// it to the units that list AP-06. (confirm: factory shape.) The four functions that need no
// secret are also exported on their own.
//
// Rules for callers:
//  - an output of sha256/hmac is stored only in a `*_hash` column, of encryptField only in a
//    `*_encrypted` column (doc 05 §0);
//  - plaintext secrets are never logged; a decryptField call is audited by the caller where
//    doc 08 requires access logging (LLD behaviour 6).
import type { Config } from "../config/index.js";
import { createFieldCipher } from "./envelope.js";
import { deriveKeys, hmacSha256, sha256, timingSafeEqual } from "./hash.js";
import { createKekProvider } from "./kek.js";
import type { KmsClient } from "./kek.js";
import { createTokenSigner, randomOtp, randomToken } from "./tokens.js";
import type { VerifiedToken } from "./tokens.js";

export { CryptoError } from "./errors.js";
export { sha256, timingSafeEqual } from "./hash.js";
export type { KmsClient } from "./kek.js";
export { randomOtp, randomToken } from "./tokens.js";
export type { VerifiedToken } from "./tokens.js";

export interface Crypto {
  /** CSPRNG token, base64url; default 32 bytes, never fewer than 16. */
  randomToken(bytes?: number): string;
  /** 6 digits from the CSPRNG, unbiased. */
  randomOtp(): string;
  /** SHA-256 hex; for tokens with at least 128 bits of entropy. */
  sha256(value: string | Uint8Array): string;
  /** HMAC-SHA-256 hex with the server pepper; for low-entropy values (OTP, recovery code, contact target, throttle key, PAN). */
  hmac(value: string): string;
  /** Envelope-encrypts under the active key version: [key version | wrapped data key | iv | ciphertext | tag]. */
  encryptField(plain: string): Promise<Uint8Array>;
  /** Decrypts a blob of any key version still held by the key-encryption key. */
  decryptField(blob: Uint8Array): Promise<string>;
  /** Constant-time equality of two secrets. */
  timingSafeEqual(a: string, b: string): boolean;
  /** HMAC-signed token with the expiry inside; the payload is readable, so it holds no PII (QUO-03). */
  signToken(payload: string, expiresAt: Date): string;
  verifyToken(token: string, now?: Date): VerifiedToken;
}

/**
 * Builds the unit. `kms` is required by the key drivers `kms` and `kms-public-key` and unused by
 * `file`; without it those drivers throw CryptoError here, at start-up.
 */
export function createCrypto(config: Config, kms?: KmsClient): Crypto {
  const { hashKey, signKey } = deriveKeys(config.crypto.pepper.reveal());
  const cipher = createFieldCipher(createKekProvider(config.crypto.kek, kms), config.crypto.activeKeyVersion);
  const signer = createTokenSigner(signKey);
  return Object.freeze({
    randomToken,
    randomOtp,
    sha256,
    hmac: (value: string) => hmacSha256(hashKey, value),
    encryptField: cipher.encryptField,
    decryptField: cipher.decryptField,
    timingSafeEqual,
    signToken: signer.signToken,
    verifyToken: signer.verifyToken,
  });
}
