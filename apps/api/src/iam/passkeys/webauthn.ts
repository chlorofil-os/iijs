/**
 * IAM-06 the WebAuthn checks (WebAuthn Level 3 §7.1, §7.2) on node:crypto, without a database. The site asks for no
 * attestation, so a new passkey is trusted for what it later signs and not for its maker. User verification is always asked:
 * a passkey stands for two factors here. Every refusal is the same `WebAuthnError`.
 */
import { createHash, createPublicKey, timingSafeEqual, verify, type KeyObject } from "node:crypto";

export class WebAuthnError extends Error {
  constructor(reason: string) {
    super(`webauthn: ${reason}`);
    this.name = "WebAuthnError";
  }
}

type Cbor = number | string | boolean | null | Buffer | Cbor[] | Map<Cbor, Cbor>;
const MAX_DEPTH = 6;

/** The CBOR subset of WebAuthn: definite lengths, no tags, no floats. Gives the value and where it ends. */
export function readCbor(bytes: Buffer, start = 0, depth = 0): { value: Cbor; end: number } {
  if (depth > MAX_DEPTH) throw new WebAuthnError("nested too deep");
  const take = (from: number, length: number): Buffer => {
    if (length < 0 || from + length > bytes.length) throw new WebAuthnError("truncated");
    return bytes.subarray(from, from + length);
  };
  const head = take(start, 1)[0] ?? 0;
  const major = head >> 5;
  const info = head & 31;
  let end = start + 1;
  let size = info;
  if (info >= 24) {
    const width = { 24: 1, 25: 2, 26: 4 }[info];
    if (width === undefined) throw new WebAuthnError("unsupported length");
    size = take(end, width).readUIntBE(0, width);
    end += width;
  }
  if (major === 0) return { value: size, end };
  if (major === 1) return { value: -1 - size, end };
  if (major === 2) return { value: take(end, size), end: end + size };
  if (major === 3) return { value: take(end, size).toString("utf8"), end: end + size };
  if (major === 4) {
    const list: Cbor[] = [];
    for (let index = 0; index < size; index += 1) {
      const item = readCbor(bytes, end, depth + 1);
      list.push(item.value);
      end = item.end;
    }
    return { value: list, end };
  }
  if (major === 5) {
    const map = new Map<Cbor, Cbor>();
    for (let index = 0; index < size; index += 1) {
      const key = readCbor(bytes, end, depth + 1);
      const item = readCbor(bytes, key.end, depth + 1);
      if (map.has(key.value)) throw new WebAuthnError("repeated key");
      map.set(key.value, item.value);
      end = item.end;
    }
    return { value: map, end };
  }
  if (major === 7 && (info === 20 || info === 21 || info === 22)) return { value: info === 22 ? null : info === 21, end };
  throw new WebAuthnError("unsupported type");
}

/** The algorithms offered at registration, by COSE number: ES256, EdDSA (Ed25519), RS256. */
export const ALGORITHMS: readonly number[] = [-7, -8, -257];

function keyOf(cose: Buffer): { key: KeyObject; digest: "sha256" | null } {
  const { value: map } = readCbor(cose);
  if (!(map instanceof Map)) throw new WebAuthnError("no public key");
  const part = (label: number, length?: number): string => {
    const bytes = map.get(label);
    if (!Buffer.isBuffer(bytes) || (length !== undefined && bytes.length !== length)) throw new WebAuthnError("malformed public key");
    return bytes.toString("base64url");
  };
  const [type, algorithm, curve] = [map.get(1), map.get(3), map.get(-1)];
  try {
    if (type === 2 && algorithm === -7 && curve === 1) return { key: createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: part(-2, 32), y: part(-3, 32) } }), digest: "sha256" };
    if (type === 1 && algorithm === -8 && curve === 6) return { key: createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: part(-2, 32) } }), digest: null };
    if (type === 3 && algorithm === -257) {
      const key = createPublicKey({ format: "jwk", key: { kty: "RSA", n: part(-1), e: part(-2) } });
      if ((key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048) return { key, digest: "sha256" };
    }
  } catch (error) {
    if (error instanceof WebAuthnError) throw error;
  }
  throw new WebAuthnError("unsupported public key");
}

const sha256 = (value: string | Buffer): Buffer => createHash("sha256").update(value).digest();

export interface Site {
  origin: string;
  rpId: string;
}

interface AuthenticatorData {
  counter: number;
  isBackupEligible: boolean;
  isBackedUp: boolean;
  credential?: { id: Buffer; publicKey: Buffer; modelId: string };
}

function readAuthenticatorData(data: Buffer, site: Site): AuthenticatorData {
  if (data.length < 37) throw new WebAuthnError("short authenticator data");
  if (!timingSafeEqual(data.subarray(0, 32), sha256(site.rpId))) throw new WebAuthnError("another site");
  const flags = data[32] ?? 0;
  if ((flags & 0x01) === 0 || (flags & 0x04) === 0) throw new WebAuthnError("the user was not verified");
  const isBackupEligible = (flags & 0x08) !== 0;
  const isBackedUp = (flags & 0x10) !== 0;
  if (isBackedUp && !isBackupEligible) throw new WebAuthnError("contradicting backup flags");
  const answer: AuthenticatorData = { counter: data.readUInt32BE(33), isBackupEligible, isBackedUp };
  if ((flags & 0x40) === 0) return answer;
  if (data.length < 55) throw new WebAuthnError("short credential data");
  const length = data.readUInt16BE(53);
  if (length < 16 || length > 1023 || data.length <= 55 + length) throw new WebAuthnError("bad credential id");
  const keyStart = 55 + length;
  const model = data.subarray(37, 53).toString("hex");
  return { ...answer, credential: { id: Buffer.from(data.subarray(55, keyStart)), publicKey: Buffer.from(data.subarray(keyStart, readCbor(data, keyStart).end)),
    modelId: `${model.slice(0, 8)}-${model.slice(8, 12)}-${model.slice(12, 16)}-${model.slice(16, 20)}-${model.slice(20)}` } };
}

function checkClientData(bytes: Buffer, expected: { type: "webauthn.create" | "webauthn.get"; challenge: string }, site: Site): void {
  let client: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try {
    client = JSON.parse(bytes.toString("utf8")) as typeof client;
  } catch {
    throw new WebAuthnError("unreadable client data");
  }
  if (client === null || typeof client !== "object" || client.type !== expected.type) throw new WebAuthnError("another ceremony");
  if (client.challenge !== expected.challenge) throw new WebAuthnError("another challenge");
  if (client.origin !== site.origin || client.crossOrigin === true) throw new WebAuthnError("another origin");
}

/** The challenge a response answers, to look it up; it proves nothing until `verify…` has compared it. */
export function challengeOf(clientDataJSON: Buffer): string {
  try {
    const value = (JSON.parse(clientDataJSON.toString("utf8")) as { challenge?: unknown } | null)?.challenge;
    if (typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value)) return value;
  } catch {
    throw new WebAuthnError("unreadable client data");
  }
  throw new WebAuthnError("no challenge");
}

export interface NewCredential extends Omit<AuthenticatorData, "credential"> {
  id: Buffer;
  publicKey: Buffer;
  modelId: string;
}

export function verifyRegistration(response: { clientDataJSON: Buffer; attestationObject: Buffer }, challenge: string, site: Site): NewCredential {
  checkClientData(response.clientDataJSON, { type: "webauthn.create", challenge }, site);
  const { value } = readCbor(response.attestationObject);
  const authData = value instanceof Map ? value.get("authData") : undefined;
  if (!Buffer.isBuffer(authData)) throw new WebAuthnError("no authenticator data");
  const { credential, ...facts } = readAuthenticatorData(authData, site);
  if (credential === undefined) throw new WebAuthnError("no credential");
  keyOf(credential.publicKey);
  return { ...facts, ...credential };
}

export function verifyAssertion(response: { clientDataJSON: Buffer; authenticatorData: Buffer; signature: Buffer }, challenge: string, publicKey: Buffer, site: Site): Omit<AuthenticatorData, "credential"> {
  checkClientData(response.clientDataJSON, { type: "webauthn.get", challenge }, site);
  const { counter, isBackedUp, isBackupEligible } = readAuthenticatorData(response.authenticatorData, site);
  const { key, digest } = keyOf(publicKey);
  if (!verify(digest, Buffer.concat([response.authenticatorData, sha256(response.clientDataJSON)]), key, response.signature)) throw new WebAuthnError("wrong signature");
  return { counter, isBackedUp, isBackupEligible };
}
