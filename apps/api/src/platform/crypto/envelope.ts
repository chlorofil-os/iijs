// AP-06 crypto: envelope encryption of `*_encrypted` columns (specs/16 "## AP-06", behaviour 2
// and 3; doc 05 §0). The value is encrypted with AES-256-GCM under a fresh data key; the data key
// is wrapped by the key-encryption key of the active version.
//
// Blob: [key version | wrapped data key | iv | ciphertext | tag]
//   key version       4 bytes, unsigned, big-endian
//   wrapped key size  2 bytes, unsigned, big-endian  (confirm: the LLD layout has no length field,
//                     but the wrapped key differs in size per driver, so one is needed to parse)
//   wrapped data key  that many bytes
//   iv                12 bytes
//   ciphertext        the rest but the last 16 bytes
//   tag               16 bytes
// The header (version, size, wrapped key) is the associated data of the value's GCM, so a blob
// whose header was changed does not decrypt.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { CryptoError } from "./errors.js";
import type { KekProvider } from "./kek.js";

const VERSION_BYTES = 4;
const SIZE_BYTES = 2;
const HEADER_FIXED_BYTES = VERSION_BYTES + SIZE_BYTES;
const DATA_KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_VERSION = 0xffff_ffff;
const MAX_WRAPPED_BYTES = 0xffff;

export interface FieldCipher {
  encryptField(plain: string): Promise<Uint8Array>;
  decryptField(blob: Uint8Array): Promise<string>;
}

/**
 * `activeVersion` is the key version of new blobs. Rotation is a new active version in config:
 * old blobs still decrypt because decryptField takes the version from the blob; the owner of a
 * column re-encrypts lazily or by a job (decryptField, then encryptField).
 */
export function createFieldCipher(kek: KekProvider, activeVersion: number): FieldCipher {
  if (!Number.isInteger(activeVersion) || activeVersion < 1 || activeVersion > MAX_VERSION) {
    throw new CryptoError("active key version must be a whole number from 1");
  }

  return {
    async encryptField(plain) {
      const dataKey = randomBytes(DATA_KEY_BYTES);
      try {
        const wrapped = await kek.wrap(activeVersion, dataKey);
        if (wrapped.length === 0 || wrapped.length > MAX_WRAPPED_BYTES) throw new CryptoError("wrapped data key has an invalid length");
        const header = Buffer.alloc(HEADER_FIXED_BYTES + wrapped.length);
        header.writeUInt32BE(activeVersion, 0);
        header.writeUInt16BE(wrapped.length, VERSION_BYTES);
        header.set(wrapped, HEADER_FIXED_BYTES);
        const iv = randomBytes(IV_BYTES);
        const cipher = createCipheriv("aes-256-gcm", dataKey, iv);
        cipher.setAAD(header);
        const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
        return Buffer.concat([header, iv, ciphertext, cipher.getAuthTag()]);
      } catch (cause) {
        if (cause instanceof CryptoError) throw cause;
        throw new CryptoError("field cannot be encrypted", { cause });
      } finally {
        dataKey.fill(0);
      }
    },

    async decryptField(blob) {
      const bytes = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
      if (bytes.length < HEADER_FIXED_BYTES) throw new CryptoError("encrypted field is malformed");
      const version = bytes.readUInt32BE(0);
      const wrappedSize = bytes.readUInt16BE(VERSION_BYTES);
      const headerEnd = HEADER_FIXED_BYTES + wrappedSize;
      if (version < 1 || wrappedSize === 0 || bytes.length < headerEnd + IV_BYTES + TAG_BYTES) {
        throw new CryptoError("encrypted field is malformed");
      }
      const header = bytes.subarray(0, headerEnd);
      const iv = bytes.subarray(headerEnd, headerEnd + IV_BYTES);
      const ciphertext = bytes.subarray(headerEnd + IV_BYTES, bytes.length - TAG_BYTES);
      const tag = bytes.subarray(bytes.length - TAG_BYTES);

      let dataKey: Uint8Array | undefined;
      try {
        dataKey = await kek.unwrap(version, bytes.subarray(HEADER_FIXED_BYTES, headerEnd));
        if (dataKey.length !== DATA_KEY_BYTES) throw new CryptoError("unwrapped data key has the wrong length");
        const decipher = createDecipheriv("aes-256-gcm", dataKey, iv);
        decipher.setAAD(header);
        decipher.setAuthTag(tag);
        const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        try {
          return plain.toString("utf8");
        } finally {
          plain.fill(0);
        }
      } catch (cause) {
        if (cause instanceof CryptoError) throw cause;
        // Tampered or truncated blob, or the wrong key. No cause: nothing of the blob is kept.
        throw new CryptoError("field cannot be decrypted");
      } finally {
        dataKey?.fill(0);
      }
    },
  };
}
