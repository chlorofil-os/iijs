// AP-06 crypto: the key-encryption key (KEK) that wraps data keys (specs/16 "## AP-06",
// behaviour 2 and 3; drivers of doc 20 §4: file, kms, kms-public-key).
import {
  constants,
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  publicEncrypt,
  randomBytes,
} from "node:crypto";
import type { KeyObject } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { KekConfig } from "../config/index.js";
import { CryptoError } from "./errors.js";

/** The interface of doc 20 §4: wrap, unwrap, key version. One implementation per driver. */
export interface KekProvider {
  /** Wraps a data key under the KEK of `version`. */
  wrap(version: number, dataKey: Uint8Array): Promise<Uint8Array>;
  /** Unwraps a data key that was wrapped under the KEK of `version`. */
  unwrap(version: number, wrapped: Uint8Array): Promise<Uint8Array>;
}

/**
 * What the two KMS drivers need from a KMS. The specs name no KMS product (doc 20 §4 says only
 * `kms` and `kms-public-key`), so this unit ships no KMS client: the composition root passes one
 * for the chosen service. `keyRef` is KekConfig.keyRef, `version` the key version of the blob.
 * (confirm: this port and which KMS; the key version of the blob must map to a KMS key version.)
 */
export interface KmsClient {
  /** Driver `kms`: the KMS wraps with its symmetric key. */
  wrap(keyRef: string, version: number, dataKey: Uint8Array): Promise<Uint8Array>;
  /** Both KMS drivers: the KMS unwraps; with `kms-public-key` the private key never leaves it. */
  unwrap(keyRef: string, version: number, wrapped: Uint8Array): Promise<Uint8Array>;
  /** Driver `kms-public-key`: the public key of the version, PEM (SPKI). The app wraps with it. */
  getPublicKey(keyRef: string, version: number): Promise<string>;
}

const KEY_BYTES = 32;
const WRAP_IV_BYTES = 12;
const WRAP_TAG_BYTES = 16;

function versionAad(version: number): Buffer {
  const aad = Buffer.alloc(4);
  aad.writeUInt32BE(version);
  return aad;
}

/**
 * Driver `file` (profile S and dev): symmetric KEKs in a file kept outside the repo.
 * (confirm: file format. The config has one KEY_REF and rotation needs the old versions next to
 * the active one, so the file is a JSON object of version to base64 key of 32 bytes:
 * `{"1": "<base64>", "2": "<base64>"}`.)
 * The data key is wrapped with AES-256-GCM under the KEK, the version as associated data:
 * [iv 12 | wrapped key 32 | tag 16]. (confirm: GCM rather than AES key wrap, RFC 3394.)
 * The file is read on first use and kept in memory; a key added to the file is seen after a restart.
 */
function fileKek(path: string): KekProvider {
  let loading: Promise<Map<number, Buffer>> | undefined;

  async function load(): Promise<Map<number, Buffer>> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(path, "utf8"));
    } catch {
      // No cause attached: a JSON syntax error can quote part of the key file.
      throw new CryptoError("key file cannot be read or is not JSON");
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new CryptoError("key file must be a JSON object of version to base64 key");
    }
    const keys = new Map<number, Buffer>();
    for (const [name, value] of Object.entries(parsed)) {
      if (!/^[1-9][0-9]{0,8}$/.test(name) || typeof value !== "string") {
        throw new CryptoError("key file holds an invalid entry");
      }
      const key = Buffer.from(value, "base64");
      if (key.length !== KEY_BYTES) throw new CryptoError("key file holds a key that is not 32 bytes");
      keys.set(Number(name), key);
    }
    return keys;
  }

  async function keyOf(version: number): Promise<Buffer> {
    if (loading === undefined) {
      loading = load();
      // A failed read is not remembered: the next call tries again.
      loading.catch(() => {
        loading = undefined;
      });
    }
    const key = (await loading).get(version);
    if (key === undefined) throw new CryptoError(`no key-encryption key of version ${version}`);
    return key;
  }

  return {
    async wrap(version, dataKey) {
      const key = await keyOf(version);
      const iv = randomBytes(WRAP_IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(versionAad(version));
      const body = Buffer.concat([cipher.update(dataKey), cipher.final()]);
      return Buffer.concat([iv, body, cipher.getAuthTag()]);
    },
    async unwrap(version, wrapped) {
      const key = await keyOf(version);
      if (wrapped.length !== WRAP_IV_BYTES + KEY_BYTES + WRAP_TAG_BYTES) throw new CryptoError("wrapped data key has the wrong length");
      const blob = Buffer.from(wrapped);
      const decipher = createDecipheriv("aes-256-gcm", key, blob.subarray(0, WRAP_IV_BYTES));
      decipher.setAAD(versionAad(version));
      decipher.setAuthTag(blob.subarray(blob.length - WRAP_TAG_BYTES));
      try {
        return Buffer.concat([decipher.update(blob.subarray(WRAP_IV_BYTES, blob.length - WRAP_TAG_BYTES)), decipher.final()]);
      } catch {
        throw new CryptoError("data key cannot be unwrapped");
      }
    },
  };
}

async function kmsCall<T>(what: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (cause) {
    throw new CryptoError(`KMS ${what} failed`, { cause });
  }
}

/** Driver `kms` (profile M): a symmetric key in the KMS wraps and unwraps. */
function kmsKek(keyRef: string, kms: KmsClient): KekProvider {
  return {
    wrap: (version, dataKey) => kmsCall("wrap", () => kms.wrap(keyRef, version, dataKey)),
    unwrap: (version, wrapped) => kmsCall("unwrap", () => kms.unwrap(keyRef, version, wrapped)),
  };
}

/**
 * Driver `kms-public-key` (profile L): the app wraps with the public key; only the KMS/HSM, which
 * keeps the private key, can unwrap. No decrypting key is stored on the app or database server.
 * (confirm: RSA-OAEP with SHA-256; the KMS key must be an RSA key that decrypts with the same padding.)
 */
function kmsPublicKeyKek(keyRef: string, kms: KmsClient): KekProvider {
  const publicKeys = new Map<number, Promise<KeyObject>>();

  function publicKeyOf(version: number): Promise<KeyObject> {
    let key = publicKeys.get(version);
    if (key === undefined) {
      key = kmsCall("public key read", async () => createPublicKey(await kms.getPublicKey(keyRef, version)));
      publicKeys.set(version, key);
      key.catch(() => {
        publicKeys.delete(version);
      });
    }
    return key;
  }

  return {
    async wrap(version, dataKey) {
      const key = await publicKeyOf(version);
      try {
        return publicEncrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, dataKey);
      } catch (cause) {
        throw new CryptoError("data key cannot be wrapped with the public key", { cause });
      }
    },
    unwrap: (version, wrapped) => kmsCall("unwrap", () => kms.unwrap(keyRef, version, wrapped)),
  };
}

/** The KEK provider of the driver selected at installation (KEY_DRIVER). */
export function createKekProvider(config: KekConfig, kms?: KmsClient): KekProvider {
  if (config.driver === "file") return fileKek(config.keyRef);
  if (kms === undefined) throw new CryptoError(`key driver ${config.driver} needs a KMS client`);
  return config.driver === "kms" ? kmsKek(config.keyRef, kms) : kmsPublicKeyKek(config.keyRef, kms);
}
