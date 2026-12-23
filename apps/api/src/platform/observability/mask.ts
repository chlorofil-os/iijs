// AP-15 observability, masking (specs/16 "## AP-15", behaviour 1): mobile, email, PAN, account
// numbers, tokens and OTPs are masked or dropped by key and by pattern; a log line never holds a
// name or a contact (doc 06 §11, doc 08 §5, doc 20 §8).
//
// The specs name the classes of data, not the key names, the patterns or the replacement texts.
// Those below are the smallest set that covers the classes and the column names of doc 05, and
// are marked (confirm). When in doubt a value is masked: a masked id costs a look-up, a logged
// PAN cannot be taken back.

/** The fields of a log line. */
export type Fields = Record<string, unknown>;

const REDACTED = "[redacted]";
const CODE = "[code]";
const UNSERIALISABLE = "[unserialisable]";

/** Nesting below which a value is not walked any further. (confirm: the specs give no depth) */
const MAX_DEPTH = 8;

// ---------------------------------------------------------------------------------------------
// By pattern
// ---------------------------------------------------------------------------------------------

/** A regular-expression fragment that matches the word in any letter case. */
function anyCase(word: string): string {
  return [...word].map((letter) => (/[a-z]/.test(letter) ? `[${letter}${letter.toUpperCase()}]` : letter)).join("");
}

// Text reaches a log encoded as well as plain: the URL or form body of a failed provider call
// (`mobiles=%2B919876543210&message=Your%20OTP%20is%20482913`), a JSON document inside a string
// (a literal `\n` before the code). There the character before a sample is the hex digit or the
// letter that ends an escape, so "no letter or digit before" alone would let the sample through.
// A sample may therefore also start right after an escape: a percent escape of a character that
// is no letter or digit (also encoded twice, `%2520`), or a backslash escape (`\n`, `\t`,
// `\u000a`, `\x0a`), the backslash itself plain or percent-encoded. (confirm: the set of escapes)
const PERCENT = "%(?:25)*";
/** The two hex digits of a percent escape whose character is not an ASCII letter or digit. */
const ENCODED_BYTE = "(?:[0-2][0-9A-Fa-f]|3[A-Fa-f]|40|5[B-Fb-f]|60|7[B-Fb-f]|[89A-Fa-f][0-9A-Fa-f])";
const PERCENT_ESCAPE = `${PERCENT}${ENCODED_BYTE}`;
const BACKSLASH = `(?:\\\\|${PERCENT}5[Cc])`;
const BACKSLASH_ESCAPE = `${BACKSLASH}(?:[nrtbfv]|u[0-9A-Fa-f]{4}|x[0-9A-Fa-f]{2})`;
const ESCAPE_BEFORE = `(?<=${PERCENT_ESCAPE}|${BACKSLASH_ESCAPE})`;

/** A fragment that matches where the text before is none of the characters, or is an escape. */
function notAfter(characters: string): string {
  return `(?:(?<![${characters}])|${ESCAPE_BEFORE})`;
}

/** A space as it is written in a URL or a form body. */
const ENCODED_SPACE = `${PERCENT}20|\\+`;
/** `=`, `&` and `@`, plain or encoded. */
const EQUALS = `(?:=|${PERCENT}3[Dd])`;
const ENCODED_AMPERSAND = `${PERCENT}26`;
const AT = `(?:@|${PERCENT}40|${BACKSLASH}[uU]0040)`;
// The local part of an e-mail address: `+`, `-`, `.` and `_` may be percent-encoded; any other
// percent escape ends it, so that an address inside encoded text does not take the text before
// it along.
const EMAIL_LOCAL = `(?:[A-Za-z0-9._+-]|${PERCENT}(?:2[BbDdEe]|5[Ff])|%(?!(?:25)*${ENCODED_BYTE}))+`;

const ALNUM_BEFORE = notAfter("A-Za-z0-9");
const ALNUM_AFTER = "(?![A-Za-z0-9])";
// A digit run that is part of a decimal number (an amount, a fraction of a second) is not an id.
const NUMBER_BEFORE = `${ALNUM_BEFORE}(?<!\\d\\.)`;
const NUMBER_AFTER = `${ALNUM_AFTER}(?!\\.\\d)`;

const SECRET_PARAMETER_NAMES = [
  `[A-Za-z0-9_-]*(?:${["token", "otp", "password", "passwd", "secret", "signature"].map(anyCase).join("|")})`,
  `(?:(?:${["otp", "totp", "verification", "recovery", "login", "auth", "magic"].map(anyCase).join("|")})[_-])?${anyCase("code")}`,
  `${anyCase("api")}[_-]?${anyCase("key")}`,
].join("|");

// One scan from left to right; at one position the first alternative that matches wins. The
// "keep" alternatives come first so that an id is never read as a phone or account number.
// (confirm: every pattern; the specs say "by pattern" and give none)
const PATTERNS: ReadonlyArray<readonly [name: string, source: string]> = [
  // Kept: a UUID (request id, user id) and a hex digest (rate card checksum).
  ["uuid", `${ALNUM_BEFORE}[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}${ALNUM_AFTER}`],
  ["hex", `${ALNUM_BEFORE}(?=\\d*[a-fA-F])(?:[0-9a-f]{32,}|[0-9A-F]{32,})${ALNUM_AFTER}`],
  // Tokens and credentials.
  ["jwt", "eyJ[A-Za-z0-9_-]{5,}\\.[A-Za-z0-9_-]{5,}\\.[A-Za-z0-9_-]*"],
  ["urlCredentials", "(?<![A-Za-z0-9+.-])(?<urlScheme>[A-Za-z][A-Za-z0-9+.-]*:\\/\\/)[^\\s\\/@:]+(?::[^\\s\\/@]*)?@"],
  ["bearer", `${ALNUM_BEFORE}(?<bearerWord>[Bb]earer(?:\\s|${ENCODED_SPACE})+)[A-Za-z0-9._~+\\/=_-]+`],
  [
    "parameter",
    `${notAfter("A-Za-z0-9_-")}(?<parameterName>${SECRET_PARAMETER_NAMES})(?<parameterEquals>${EQUALS})(?:(?!${ENCODED_AMPERSAND})[^&\\s"'<>;,])+`,
  ],
  ["prefixedToken", `${notAfter("A-Za-z0-9_")}[A-Za-z]{1,8}_(?=[A-Za-z0-9]*\\d)[A-Za-z0-9]{20,}${ALNUM_AFTER}`],
  [
    "opaqueToken",
    `${notAfter("A-Za-z0-9_-")}(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*\\d)[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])`,
  ],
  // Contact and identity.
  ["email", `${notAfter("A-Za-z0-9._%+-")}${EMAIL_LOCAL}${AT}[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+`],
  // Kept: a percent escape. Taken whole, so that its two hex digits are never read as the start
  // of the number that follows it (`%20` + a mobile number is not a 12-digit number).
  ["escape", PERCENT_ESCAPE],
  ["gstin", `${ALNUM_BEFORE}\\d{2}[A-Za-z]{5}\\d{4}[A-Za-z][A-Za-z0-9][Zz][A-Za-z0-9]`],
  // No word boundary: a PAN is masked wherever its ten characters appear.
  ["pan", "[A-Za-z]{5}\\d{4}[A-Za-z]"],
  ["mobile", `${NUMBER_BEFORE}(?:\\+?91(?:[\\s-]|${ENCODED_SPACE})?|0)?[6-9]\\d{4}(?:[\\s-]|${ENCODED_SPACE})?\\d{5}${NUMBER_AFTER}`],
  ["aadhaar", `${NUMBER_BEFORE}[2-9]\\d{3}(?:[ -]|${ENCODED_SPACE})?\\d{4}(?:[ -]|${ENCODED_SPACE})?\\d{4}${NUMBER_AFTER}`],
  ["account", `${NUMBER_BEFORE}\\d{9,18}${NUMBER_AFTER}`],
  // A 6-digit OTP. Other lengths are masked by key only.
  ["code", `${NUMBER_BEFORE}\\d{6}${NUMBER_AFTER}`],
];

const SCAN = new RegExp(PATTERNS.map(([name, source]) => `(?<${name}>${source})`).join("|"), "g");

function replacement(match: string, groups: Record<string, string | undefined>): string {
  if (groups.uuid !== undefined || groups.hex !== undefined || groups.escape !== undefined) return match;
  if (groups.urlCredentials !== undefined) return `${groups.urlScheme ?? ""}${REDACTED}@`;
  if (groups.bearer !== undefined) return `${groups.bearerWord ?? ""}${REDACTED}`;
  if (groups.parameter !== undefined) return `${groups.parameterName ?? ""}${groups.parameterEquals ?? "="}${REDACTED}`;
  if (groups.email !== undefined) return "[email]";
  if (groups.gstin !== undefined) return "[gstin]";
  if (groups.pan !== undefined) return "[pan]";
  if (groups.mobile !== undefined) return "[mobile]";
  if (groups.aadhaar !== undefined) return "[aadhaar]";
  if (groups.account !== undefined) return "[account]";
  if (groups.code !== undefined) return CODE;
  return REDACTED; // jwt, prefixedToken, opaqueToken
}

/** Masks, by pattern, whatever in the text looks like a contact, an identity number, a token or an OTP. */
export function maskText(text: string): string {
  return text.replace(SCAN, (match: string, ...rest: unknown[]) => {
    const groups = rest[rest.length - 1] as Record<string, string | undefined>;
    return replacement(match, groups);
  });
}

// ---------------------------------------------------------------------------------------------
// By key
// ---------------------------------------------------------------------------------------------

// A key that ends with one of these words states a fact about the thing (its id, a count, a
// time, a flag), not the thing itself: `token_id`, `otp_sent_count`, `mobile_verified_at`.
// Its value is still masked by pattern.
const FACT_SUFFIXES = new Set(["id", "ids", "count", "at", "on", "verified", "status"]);

const SECRET_WORDS = new Set([
  "token",
  "tokens",
  "jwt",
  "otp",
  "otps",
  "totp",
  "secret",
  "secrets",
  "password",
  "passwd",
  "passphrase",
  "pepper",
  "kek",
  "authorization",
  "cookie",
  "cookies",
  "credential",
  "credentials",
  "signature",
  "nonce",
  "csrf",
  "hash",
  "encrypted",
  "ciphertext",
  "apikey",
]);
const SECRET_KEY_QUALIFIERS = ["api", "private", "secret", "access", "signing", "encryption"];
const SECRET_CODE_QUALIFIERS = ["otp", "totp", "verification", "recovery", "login", "auth", "magic", "invite", "backup", "reset", "security", "sms", "whatsapp"];

const PERSON_NAME_WORDS = new Set(["fullname", "firstname", "lastname", "surname"]);
const PERSON_NAME_QUALIFIERS = [
  "full",
  "first",
  "last",
  "middle",
  "given",
  "family",
  "insured",
  "holder",
  "policyholder",
  "customer",
  "client",
  "owner",
  "proposer",
  "nominee",
  "applicant",
  "payee",
  "beneficiary",
  "father",
  "mother",
  "spouse",
  "legal",
  "display",
  "contact",
  "person",
  "partner",
  "user",
];
const NETWORK_ADDRESS_QUALIFIERS = ["ip", "mac", "remote", "bind", "listen", "host"];
const NUMBER_WORDS = ["number", "no", "num"];

/** What the key says about its value: replace it whole, treat digits as a code, or nothing. */
type KeyRule = { replace: string } | "code" | "plain";

function words(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "");
}

function keyRule(key: string): KeyRule {
  const list = words(key);
  const last = list[list.length - 1];
  if (last === undefined || FACT_SUFFIXES.has(last)) return "plain";
  const has = (word: string): boolean => list.includes(word);
  const hasAny = (candidates: readonly string[]): boolean => candidates.some(has);
  const isCode = has("code") || has("codes");

  // Tokens, OTPs, codes, hashes, encrypted values and credentials: dropped.
  if (list.some((word) => SECRET_WORDS.has(word))) return { replace: REDACTED };
  if (has("key") && hasAny(SECRET_KEY_QUALIFIERS)) return { replace: REDACTED };
  if (has("magic") && has("link")) return { replace: REDACTED };
  if (isCode && hasAny(SECRET_CODE_QUALIFIERS)) return { replace: REDACTED };

  // Names and contacts: never logged.
  if (list.some((word) => PERSON_NAME_WORDS.has(word)) || (last === "name" && hasAny(PERSON_NAME_QUALIFIERS))) return { replace: "[name]" };
  if (has("email") || has("emails")) return { replace: "[email]" };
  if (hasAny(["mobile", "phone", "telephone", "whatsapp", "msisdn"])) return { replace: "[mobile]" };
  if (has("pan")) return { replace: "[pan]" };
  if (has("gstin")) return { replace: "[gstin]" };
  if (has("aadhaar") || has("aadhar")) return { replace: "[aadhaar]" };
  if (hasAny(["account", "accounts", "iban"])) return { replace: "[account]" };
  if ((has("address") || has("addresses")) && !hasAny(NETWORK_ADDRESS_QUALIFIERS)) return { replace: "[address]" };
  if ((has("registration") || has("vehicle")) && hasAny(NUMBER_WORDS)) return { replace: "[registration]" };

  return isCode ? "code" : "plain";
}

// ---------------------------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------------------------

function isBinary(value: object): boolean {
  return ArrayBuffer.isView(value) || value instanceof ArrayBuffer || (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer);
}

/** Sets a property as data, also when the key is `__proto__`. */
function put(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

function maskEntry(key: string, value: unknown, depth: number, ancestors: Set<object>): unknown {
  // Null and a flag say nothing about the value: `email_address: null`, `otp_verified: true`.
  if (value === null || value === undefined || typeof value === "boolean") return value;
  const rule = keyRule(key);
  if (typeof rule === "object") return rule.replace;
  return maskValue(value, rule === "code", depth, ancestors);
}

function maskError(error: Error, depth: number, ancestors: Set<object>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  out.name = maskText(String(error.name));
  out.message = maskText(String(error.message));
  if (typeof error.stack === "string") out.stack = maskText(error.stack);
  if (error.cause !== undefined) out.cause = maskValue(error.cause, false, depth + 1, ancestors);
  // What a driver adds to its errors (`code`, `detail`, `constraint`): by the same rules.
  for (const key of Object.keys(error)) {
    if (key === "name" || key === "message" || key === "stack" || key === "cause") continue;
    let entry: unknown;
    try {
      entry = maskEntry(key, (error as unknown as Record<string, unknown>)[key], depth + 1, ancestors);
    } catch {
      entry = UNSERIALISABLE;
    }
    if (entry !== undefined) put(out, maskText(key), entry);
  }
  return out;
}

function maskObject(value: object, isCode: boolean, depth: number, ancestors: Set<object>): unknown {
  if (value instanceof Error) return maskError(value, depth, ancestors);

  const toJSON = (value as { toJSON?: unknown }).toJSON;
  if (typeof toJSON === "function") {
    return maskValue((toJSON as (this: object) => unknown).call(value), isCode, depth + 1, ancestors);
  }

  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (let index = 0; index < value.length; index += 1) {
      let item: unknown;
      try {
        item = maskValue(value[index], isCode, depth + 1, ancestors);
      } catch {
        item = UNSERIALISABLE;
      }
      items.push(item === undefined ? null : item);
    }
    return items;
  }

  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    let entry: unknown;
    try {
      entry = maskEntry(key, (value as Record<string, unknown>)[key], depth + 1, ancestors);
    } catch {
      entry = UNSERIALISABLE;
    }
    // A sample can be used as a key (a map by e-mail): the key is masked by pattern too.
    if (entry !== undefined) put(out, maskText(key), entry);
  }
  return out;
}

function maskValue(value: unknown, isCode: boolean, depth: number, ancestors: Set<object>): unknown {
  switch (typeof value) {
    case "string":
      return isCode && /^\d{4,8}$/.test(value) ? CODE : maskText(value);
    case "number":
      // Under a `code` key a whole number of four digits or more is taken for an OTP; an HTTP
      // status is not. Numbers under other keys are kept: durations, counts, sizes. (confirm)
      return isCode && Number.isInteger(value) && Math.abs(value) >= 1000 ? CODE : value;
    case "bigint":
      return isCode ? CODE : value.toString();
    case "boolean":
    case "undefined":
      return value;
    case "function":
    case "symbol":
      return undefined;
    default:
      break;
  }
  if (value === null) return null;
  const object = value as object;
  try {
    if (isBinary(object)) return "[binary]";
    if (ancestors.has(object)) return "[circular]";
    if (depth >= MAX_DEPTH) return "[truncated]";
    ancestors.add(object);
    try {
      return maskObject(object, isCode, depth, ancestors);
    } finally {
      ancestors.delete(object);
    }
  } catch {
    return UNSERIALISABLE;
  }
}

/**
 * A masked copy of the fields, safe to serialise as JSON: mobile, email, PAN, bank account,
 * tokens and codes are masked or dropped by key and by pattern, at any depth. The input is not
 * changed. Never throws: what cannot be read is replaced by a marker.
 */
export function mask(fields: Fields): Fields {
  const masked = maskValue(fields, false, 0, new Set<object>());
  if (typeof masked === "object" && masked !== null && !Array.isArray(masked)) return masked as Fields;
  return {};
}
