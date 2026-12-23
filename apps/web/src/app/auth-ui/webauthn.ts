// WEB-06 auth-ui (specs/19 "## WEB-06"): passkeys through the browser's WebAuthn API. The server
// sends the creation and request options as JSON (binary members base64url, the WebAuthn Level 3
// `…JSON` form, at the top level or under `publicKey`) and takes the credential back as JSON.
// (confirm: the exact JSON form is AP-/IAM-side; this follows the WebAuthn Level 3 `toJSON` shape.)

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

function fromB64u(text: string): ArrayBuffer {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes.buffer as ArrayBuffer;
}

function toB64u(buffer: ArrayBuffer | null): string | null {
  if (buffer === null) return null;
  const bytes = new Uint8Array(buffer);
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function bin(value: unknown): ArrayBuffer {
  if (typeof value !== "string") throw new TypeError("webauthn: a binary member is not base64url");
  return fromB64u(value);
}

function unwrap(options: unknown): Json {
  if (!isRecord(options)) throw new TypeError("webauthn: options are not an object");
  const inner = options["publicKey"];
  return isRecord(inner) ? inner : options;
}

function descriptors(list: unknown): PublicKeyCredentialDescriptor[] | undefined {
  if (!Array.isArray(list)) return undefined;
  return list.filter(isRecord).map((d) => ({
    type: "public-key",
    id: bin(d["id"]),
    ...(Array.isArray(d["transports"]) ? { transports: d["transports"] as AuthenticatorTransport[] } : {}),
  }));
}

/** True when this browser has WebAuthn. */
export function passkeysSupported(): boolean {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function" && navigator.credentials !== undefined;
}

function credentialJson(credential: PublicKeyCredential): Json {
  const response = credential.response;
  let body: Json;
  if (response instanceof AuthenticatorAssertionResponse) {
    body = {
      clientDataJSON: toB64u(response.clientDataJSON),
      authenticatorData: toB64u(response.authenticatorData),
      signature: toB64u(response.signature),
      userHandle: toB64u(response.userHandle),
    };
  } else if (response instanceof AuthenticatorAttestationResponse) {
    body = {
      clientDataJSON: toB64u(response.clientDataJSON),
      attestationObject: toB64u(response.attestationObject),
      transports: typeof response.getTransports === "function" ? response.getTransports() : [],
    };
  } else {
    throw new TypeError("webauthn: unknown credential response");
  }
  return {
    id: credential.id,
    rawId: toB64u(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment ?? null,
    clientExtensionResults: JSON.parse(JSON.stringify(credential.getClientExtensionResults())) as Json,
    response: body,
  };
}

/**
 * Signs `options` (request options JSON) with a passkey; the assertion as JSON. Rejects with the
 * browser's DOMException when the user cancels (`NotAllowedError`).
 */
export async function getAssertion(options: unknown, signal?: AbortSignal): Promise<Json> {
  const o = unwrap(options);
  const allow = descriptors(o["allowCredentials"]);
  const publicKey: PublicKeyCredentialRequestOptions = {
    challenge: bin(o["challenge"]),
    ...(typeof o["rpId"] === "string" ? { rpId: o["rpId"] } : {}),
    ...(typeof o["timeout"] === "number" ? { timeout: o["timeout"] } : {}),
    ...(allow === undefined ? {} : { allowCredentials: allow }),
    userVerification: (o["userVerification"] as UserVerificationRequirement | undefined) ?? "required",
  };
  const credential = await navigator.credentials.get({ publicKey, ...(signal === undefined ? {} : { signal }) });
  if (!(credential instanceof PublicKeyCredential)) throw new TypeError("webauthn: no passkey was returned");
  return credentialJson(credential);
}

/** Creates a passkey from `options` (creation options JSON); the attestation as JSON. */
export async function createAttestation(options: unknown): Promise<Json> {
  const o = unwrap(options);
  const user = isRecord(o["user"]) ? o["user"] : {};
  const rp = isRecord(o["rp"]) ? o["rp"] : {};
  const exclude = descriptors(o["excludeCredentials"]);
  const params = Array.isArray(o["pubKeyCredParams"]) ? (o["pubKeyCredParams"] as PublicKeyCredentialParameters[]) : [];
  const publicKey: PublicKeyCredentialCreationOptions = {
    challenge: bin(o["challenge"]),
    rp: { name: String(rp["name"] ?? ""), ...(typeof rp["id"] === "string" ? { id: rp["id"] } : {}) },
    user: { id: bin(user["id"]), name: String(user["name"] ?? ""), displayName: String(user["displayName"] ?? "") },
    pubKeyCredParams: params,
    ...(typeof o["timeout"] === "number" ? { timeout: o["timeout"] } : {}),
    ...(exclude === undefined ? {} : { excludeCredentials: exclude }),
    ...(isRecord(o["authenticatorSelection"]) ? { authenticatorSelection: o["authenticatorSelection"] as AuthenticatorSelectionCriteria } : {}),
    ...(typeof o["attestation"] === "string" ? { attestation: o["attestation"] as AttestationConveyancePreference } : {}),
  };
  const credential = await navigator.credentials.create({ publicKey });
  if (!(credential instanceof PublicKeyCredential)) throw new TypeError("webauthn: no passkey was created");
  return credentialJson(credential);
}

/** True when `error` is the browser's "the user cancelled or timed out" answer. */
export function isWebAuthnCancel(error: unknown): boolean {
  return error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "AbortError");
}
