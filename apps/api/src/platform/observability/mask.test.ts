// AP-15 observability, masking (specs/16 "## AP-15", LLD tests): masking unit tests with
// real-looking samples; a log line can never contain a 6-digit OTP field or a full PAN.
// Rules: doc 06 §11 (no PII in logs, mask mobile/PAN), doc 08 §4 (data classes) and §5,
// doc 20 §8 (mobile, PAN and tokens masked). Every value below is a made-up fixture.
import { describe, expect, it } from "vitest";
import { mask, maskText } from "./mask.js";

const MOBILE = "9876543210";
const EMAIL = "asha.verma@example.in";
const PAN = "ABCPE1234F";
const GSTIN = "21ABCPE1234F1Z5";
const ACCOUNT = "50100234567891";
const AADHAAR = "2345 6789 0123";
const OTP = "482913";
const TOKEN = "rt_5f2c9a7e1b3d4c6f8a0b1c2d3e4f5a6b";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.c2lnbmF0dXJlLWZpeHR1cmU";
// The last group reads like a mobile number with the 91 prefix: an id must survive anyway.
const UUID = "0b8f6c1e-7a52-4d0b-9c3e-919876543210";
const CHECKSUM = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

describe("mask by key", () => {
  it("masks mobile, email, PAN, GSTIN, Aadhaar and bank account fields whatever the key style", () => {
    const masked = mask({
      mobile_number: MOBILE,
      mobileNumber: MOBILE,
      phone: MOBILE,
      whatsapp_number: MOBILE,
      email_address: EMAIL,
      email: EMAIL,
      pan: PAN,
      pan_number: PAN,
      panNumber: PAN,
      gstin: GSTIN,
      aadhaar_last_four_digits: "0123",
      bank_account_number: ACCOUNT,
      accountNumber: ACCOUNT,
      bankAccountMasked: "XXXXXXXXXX7891",
    });
    expect(masked).toEqual({
      mobile_number: "[mobile]",
      mobileNumber: "[mobile]",
      phone: "[mobile]",
      whatsapp_number: "[mobile]",
      email_address: "[email]",
      email: "[email]",
      pan: "[pan]",
      pan_number: "[pan]",
      panNumber: "[pan]",
      gstin: "[gstin]",
      aadhaar_last_four_digits: "[aadhaar]",
      bank_account_number: "[account]",
      accountNumber: "[account]",
      bankAccountMasked: "[account]",
    });
  });

  it("redacts tokens, OTPs, codes, hashes, encrypted values and credentials", () => {
    const masked = mask({
      access_token: TOKEN,
      refreshToken: TOKEN,
      id_token: JWT,
      csrf_token: TOKEN,
      otp: OTP,
      otp_code: OTP,
      totp: "135790",
      recovery_codes: ["k7f2-9m3q", "p4x8-2n6w"],
      verification_code: OTP,
      magic_link: "https://calc.example.in/auth/magic/" + TOKEN,
      secret_hash: CHECKSUM,
      pan_encrypted: "v1:AAECAwQFBgcICQoLDA0ODw==",
      password: "not-used-anywhere",
      authorization: "Bearer " + TOKEN,
      cookie: "__Host-session=" + TOKEN,
      api_key: "sk-fixture-000",
      apiKey: "sk-fixture-000",
    });
    for (const [key, value] of Object.entries(masked)) {
      expect(value, key).toBe("[redacted]");
    }
    expect(Object.keys(masked)).toHaveLength(17);
  });

  it("redacts a numeric OTP as well as a text one", () => {
    expect(mask({ otp: 482913, code: 482913, otp_code: 4829 })).toEqual({ otp: "[redacted]", code: "[code]", otp_code: "[redacted]" });
  });

  it("never logs a name, an address or a vehicle registration (doc 08 §4)", () => {
    const masked = mask({
      full_name: "Asha Verma",
      fullName: "Asha Verma",
      insured_name: "Asha Verma",
      account_holder_name: "Asha Verma",
      postal_address: "Plot 12, Saheed Nagar, Bhubaneswar",
      address: { city: "Bhubaneswar", pin_code: "751007" },
      vehicle_registration_number: "OD02AB1234",
    });
    expect(masked).toEqual({
      full_name: "[name]",
      fullName: "[name]",
      insured_name: "[name]",
      account_holder_name: "[name]",
      postal_address: "[address]",
      address: "[address]",
      vehicle_registration_number: "[registration]",
    });
  });

  it("keeps the fields a log line is made of", () => {
    const fields = {
      request_id: UUID,
      actor_kind: "partner",
      user_id: UUID,
      route: "/api/v1/quotes/calculate",
      status: 200,
      duration_ms: 142,
      name: "render",
      action_name: "quote_saved",
      actor_role_name: "operations",
      ip_address: "203.0.113.7",
      rate_card_checksum: CHECKSUM,
      premium_amount: "150000.00",
      od_discount_percent: "12.500",
      occurred_at: "2026-12-11T10:15:30.123Z",
      policy_start_on: "2026-12-11",
      ok: true,
      partner_id: null,
    };
    expect(mask(fields)).toEqual(fields);
  });

  it("keeps a problem code and a status code, masks a digit code", () => {
    expect(mask({ code: "validation_failed", status_code: 404, state_code: "21", ifsc_code: "HDFC0001234" })).toEqual({
      code: "validation_failed",
      status_code: 404,
      state_code: "21",
      ifsc_code: "HDFC0001234",
    });
    expect(mask({ code: OTP, pin_code: "751007", codes: [OTP, "135790"] })).toEqual({
      code: "[code]",
      pin_code: "[code]",
      codes: ["[code]", "[code]"],
    });
  });

  it("keeps facts about a secret (count, time, id, flag) but still pattern-masks their values", () => {
    expect(
      mask({
        otp_sent_count: 3,
        mobile_verified_at: "2026-12-11T10:15:30.123Z",
        token_id: UUID,
        otp_verified: true,
        email_address: null,
        partner_email_id: EMAIL,
      }),
    ).toEqual({
      otp_sent_count: 3,
      mobile_verified_at: "2026-12-11T10:15:30.123Z",
      token_id: UUID,
      otp_verified: true,
      email_address: null,
      partner_email_id: "[email]",
    });
  });
});

describe("mask by pattern", () => {
  it.each([
    [`OTP sent to ${MOBILE}`, "OTP sent to [mobile]"],
    [`OTP sent to +91 ${MOBILE}`, "OTP sent to [mobile]"],
    [`OTP sent to +91${MOBILE}.`, "OTP sent to [mobile]."],
    [`callback from 0${MOBILE}`, "callback from [mobile]"],
    ["dialled 98765 43210 twice", "dialled [mobile] twice"],
    [`invite mailed to ${EMAIL}, queued`, "invite mailed to [email], queued"],
    [`PAN ${PAN} already registered`, "PAN [pan] already registered"],
    [`pan=${PAN.toLowerCase()}`, "pan=[pan]"],
    [`supplier GSTIN ${GSTIN}`, "supplier GSTIN [gstin]"],
    [`Aadhaar ${AADHAAR} on the upload`, "Aadhaar [aadhaar] on the upload"],
    [`payout to a/c ${ACCOUNT} failed`, "payout to a/c [account] failed"],
    [`Your OTP is ${OTP}.`, "Your OTP is [code]."],
    [`code:${OTP}`, "code:[code]"],
    [OTP, "[code]"],
    [`otp=${OTP}&purpose=login`, "otp=[redacted]&purpose=login"],
    [`GET /api/v1/quotes/verify?t=${TOKEN}`, "GET /api/v1/quotes/verify?t=[redacted]"],
    [`/oauth/callback?code=4/0AfixtureCode&scope=openid`, "/oauth/callback?code=[redacted]&scope=openid"],
    [`refresh_token=${TOKEN}`, "refresh_token=[redacted]"],
    [`Authorization: Bearer ${TOKEN}`, "Authorization: Bearer [redacted]"],
    [`session ${JWT} rejected`, "session [redacted] rejected"],
    ["connect postgresql://calc_app:app-pw-1f9c77@db:5432/calc failed", "connect postgresql://[redacted]@db:5432/calc failed"],
  ])("%s", (input, expected) => {
    expect(maskText(input)).toBe(expected);
  });

  it.each([
    `request ${UUID} done`,
    `rate card ${CHECKSUM}`,
    "final premium 150000.00 on 2026-12-11",
    "sum insured 1250000.00, IDV 9876543210.50",
    "at 2026-12-11T10:15:30.123Z",
    "calculate took 142 ms for 3 lines",
    "listening on 0.0.0.0:3000",
    "no_active_rate_card for 2022-05-31",
  ])("leaves alone: %s", (input) => {
    expect(maskText(input)).toBe(input);
  });

  // Encoded text: the URL or form body of a failed SMS provider call, a JSON document inside a
  // string. The character before the sample is then the end of an escape, not a space.
  it.each([
    [`send?mobiles=%2B91${MOBILE}&message=Your%20OTP%20is%20${OTP}`, "send?mobiles=%2B[mobile]&message=Your%20OTP%20is%20[code]"],
    [`mobiles=%2B91%2098765%2043210`, "mobiles=%2B[mobile]"],
    [`to=91${MOBILE}&text=Your+OTP+is+${OTP}`, "to=[mobile]&text=Your+OTP+is+[code]"],
    [`dialled%20${MOBILE}%20twice`, "dialled%20[mobile]%20twice"],
    [`to=${EMAIL.replace("@", "%40")}`, "to=[email]"],
    [`to%3D${EMAIL.replace("@", "%2540")}%26cc%3D`, "to%3D[email]%26cc%3D"],
    [`{"to":"asha.verma\\u0040example.in"}`, `{"to":"[email]"}`],
    [`Your%2520OTP%2520is%2520${OTP}`, "Your%2520OTP%2520is%2520[code]"],
    [`text%3D${OTP}%26sender%3DCALCV2`, "text%3D[code]%26sender%3DCALCV2"],
    [`body%0A${OTP}%0D%0A`, "body%0A[code]%0D%0A"],
    [`{"text":"Your OTP is\\n${OTP}"}`, `{"text":"Your OTP is\\n[code]"}`],
    [`{\\"text\\":\\"Your OTP is\\\\n${OTP}\\"}`, `{\\"text\\":\\"Your OTP is\\\\n[code]\\"}`],
    [`code\\t${OTP}`, "code\\t[code]"],
    [`line\\u000a${OTP}`, "line\\u000a[code]"],
    [`a%2Fc%20${ACCOUNT}%20failed`, "a%2Fc%20[account]%20failed"],
    [`Aadhaar%20${AADHAAR.split(" ").join("%20")}`, "Aadhaar%20[aadhaar]"],
    [`gstin%3D${GSTIN}`, "gstin%3D[gstin]"],
    [`page=2%26otp%3D4829%26purpose%3Dlogin`, "page=2%26otp%3D[redacted]%26purpose%3Dlogin"],
    [`t%3D${TOKEN}`, "t%3D[redacted]"],
    [`%20${EMAIL.replace("@", "%40")}%20`, "%20[email]%20"],
    [`to=asha%2Bnews%40example.in`, "to=[email]"],
    [`%25${OTP}`, "%25[code]"],
    [`100%${OTP}`, "100%[code]"],
    [`Authorization:%20Bearer%20${TOKEN}`, "Authorization:%20Bearer%20[redacted]"],
  ])("encoded: %s", (input, expected) => {
    expect(maskText(input)).toBe(expected);
  });

  it("masks what a JSON document carries, however often it was encoded", () => {
    const once = JSON.stringify({ to: `+91${MOBILE}`, text: `Your OTP is\n${OTP}`, mail: EMAIL });
    const twice = JSON.stringify(once);
    const inUrl = encodeURIComponent(once);
    for (const text of [once, twice, inUrl, encodeURIComponent(inUrl)]) {
      const masked = maskText(text);
      expect(masked, text).not.toContain(OTP);
      expect(masked, text).not.toContain(MOBILE);
      expect(masked, text).not.toContain("example.in");
    }
  });

  it.each([
    `request%20${UUID}%20done`,
    `rate_card%3D${CHECKSUM}`,
    "premium_amount%3D150000.00%26on%3D2026-12-11",
    "from=2026-12-11T10%3A15%3A30.123Z",
    "took\\t142 ms\\n3 lines",
  ])("leaves alone, encoded: %s", (input) => {
    expect(maskText(input)).toBe(input);
  });

  it("masks by pattern under any key and at any depth", () => {
    const masked = mask({
      detail: `sent to ${MOBILE}`,
      target: EMAIL,
      errors: { note: [`duplicate ${PAN}`] },
      list: [{ value: ACCOUNT }, OTP],
    });
    expect(masked).toEqual({
      detail: "sent to [mobile]",
      target: "[email]",
      errors: { note: ["duplicate [pan]"] },
      list: [{ value: "[account]" }, "[code]"],
    });
  });

  it("masks a sample that is used as a key", () => {
    expect(mask({ [EMAIL]: 1, [MOBILE]: 2 })).toEqual({ "[email]": 1, "[mobile]": 2 });
  });
});

describe("mask values", () => {
  it("does not change its input", () => {
    const input = { mobile_number: MOBILE, nested: { pan: PAN, list: [OTP] } };
    const copy = structuredClone(input);
    mask(input);
    expect(input).toEqual(copy);
  });

  it("turns an Error into name, message and stack, masked", () => {
    const error = new Error(`duplicate PAN ${PAN} for ${MOBILE}`);
    const masked = mask({ err: error }) as { err: { name: string; message: string; stack: string } };
    expect(masked.err.name).toBe("Error");
    expect(masked.err.message).toBe("duplicate PAN [pan] for [mobile]");
    expect(masked.err.stack).toContain("duplicate PAN [pan] for [mobile]");
    expect(JSON.stringify(masked)).not.toContain(PAN);
    expect(JSON.stringify(masked)).not.toContain(MOBILE);
  });

  it("keeps the cause of an Error, masked", () => {
    const error = new Error("payout failed", { cause: new Error(`account ${ACCOUNT} rejected`) });
    const masked = mask({ err: error }) as { err: { cause: { message: string } } };
    expect(masked.err.cause.message).toBe("account [account] rejected");
  });

  it("prints dates as UTC instants and respects toJSON", () => {
    const secretLike = { toJSON: () => "[redacted]" };
    const masked = mask({ occurred_at: new Date("2026-12-11T10:15:30.123Z"), pepper_holder: secretLike, db: { toJSON: () => ({ appUrl: "[redacted]", poolMax: 10 }) } });
    expect(masked).toEqual({ occurred_at: "2026-12-11T10:15:30.123Z", pepper_holder: "[redacted]", db: { appUrl: "[redacted]", poolMax: 10 } });
  });

  it("never prints binary data", () => {
    expect(mask({ body: Buffer.from(`pan ${PAN}`), bytes: new Uint8Array([4, 8, 2, 9, 1, 3]) })).toEqual({ body: "[binary]", bytes: "[binary]" });
  });

  it("survives a circular reference, a throwing getter and a throwing toJSON", () => {
    const circular: Record<string, unknown> = { note: `otp ${OTP}` };
    circular.self = circular;
    const throwing = {
      get boom(): string {
        throw new Error("getter");
      },
    };
    const badJson = {
      toJSON(): never {
        throw new Error("toJSON");
      },
    };
    const masked = mask({ circular, throwing, badJson });
    const text = JSON.stringify(masked);
    expect(text).toContain("[circular]");
    expect(text).toContain("[unserialisable]");
    expect(text).not.toContain(OTP);
  });

  it("stops at a fixed depth instead of walking without end", () => {
    let deep: Record<string, unknown> = { pan: PAN };
    for (let level = 0; level < 50; level += 1) deep = { next: deep };
    const text = JSON.stringify(mask({ deep }));
    expect(text).toContain("[truncated]");
    expect(text).not.toContain(PAN);
  });

  it("the same object twice in one record is not a cycle", () => {
    const shared = { route: "/api/v1/quotes" };
    expect(mask({ a: shared, b: shared })).toEqual({ a: shared, b: shared });
  });

  it("keeps a key named __proto__ as data", () => {
    const input = JSON.parse(`{"__proto__": {"mobile_number": "${MOBILE}"}, "ok": true}`) as Record<string, unknown>;
    const masked = mask(input);
    expect(Object.getPrototypeOf(masked)).toBe(Object.prototype);
    expect(JSON.stringify(masked)).toBe('{"__proto__":{"mobile_number":"[mobile]"},"ok":true}');
  });
});

describe("a masked record can never contain a 6-digit OTP field or a full PAN", () => {
  // Deterministic generator (no Math.random): the same 500 records on every run.
  let state = 20261211;
  function next(bound: number): number {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state % bound;
  }
  function pick<T>(items: readonly T[]): T {
    return items[next(items.length)] as T;
  }
  function digits(count: number): string {
    let text = "";
    for (let index = 0; index < count; index += 1) text += String(next(10));
    return text;
  }
  function letters(count: number): string {
    let text = "";
    for (let index = 0; index < count; index += 1) text += String.fromCharCode(65 + next(26));
    return text;
  }

  const KEYS = ["otp", "otp_code", "otpCode", "code", "secret", "pan", "pan_number", "detail", "msg", "note", "value", "reason", "target", "input", "x"];
  const TEXTS: ReadonlyArray<(sample: string) => string> = [
    (sample) => sample,
    (sample) => `Your OTP is ${sample}.`,
    (sample) => `value ${sample} rejected`,
    (sample) => `(${sample})`,
    (sample) => `field:${sample}`,
    (sample) => `a=${sample}&b=1`,
    (sample) => `"${sample}"`,
    (sample) => `first ${sample}, then again ${sample}`,
    (sample) => `line one\n${sample}\nline three`,
    (sample) => `prefix_${sample}_suffix`,
    // Encoded: after a percent escape, after a backslash escape, encoded twice.
    (sample) => encodeURIComponent(`Your OTP is ${sample}.`),
    (sample) => `message=Your+OTP+is+${sample}`,
    (sample) => `a%3D${sample}%26b%3D1`,
    (sample) => `to=%2B${sample}`,
    (sample) => `%0A${sample}%0D%0A`,
    (sample) => `%2520${sample}%2520`,
    (sample) => JSON.stringify({ text: `line one\n${sample}\nline three` }),
    (sample) => JSON.stringify(JSON.stringify({ text: `tab\t${sample}` })),
    (sample) => `line\\u000a${sample}\\r\\n`,
  ];
  const SHAPES: ReadonlyArray<(key: string, value: string) => Record<string, unknown>> = [
    (key, value) => ({ [key]: value }),
    (key, value) => ({ outer: { [key]: value } }),
    (key, value) => ({ list: [{ [key]: value }] }),
    (key, value) => ({ [key]: [value, value] }),
    (key, value) => ({ err: new Error(value), [key]: value }),
  ];

  it("OTP as text under any key and in any sentence", () => {
    for (let run = 0; run < 500; run += 1) {
      const otp = digits(6);
      const record = pick(SHAPES)(pick(KEYS), pick(TEXTS)(otp));
      expect(JSON.stringify(mask(record)), JSON.stringify(record)).not.toContain(otp);
    }
  });

  it("OTP as a number under an OTP or code key", () => {
    for (let run = 0; run < 100; run += 1) {
      const otp = String(1 + next(9)) + digits(5);
      const key = pick(["otp", "otp_code", "otpCode", "code", "login_code", "secret"]);
      expect(JSON.stringify(mask({ [key]: Number(otp) })), key).not.toContain(otp);
    }
  });

  it("PAN under any key and in any sentence, upper or lower case", () => {
    for (let run = 0; run < 500; run += 1) {
      const upper = letters(5) + digits(4) + letters(1);
      const pan = next(4) === 0 ? upper.toLowerCase() : upper;
      const record = pick(SHAPES)(pick(KEYS), pick(TEXTS)(pan));
      expect(JSON.stringify(mask(record)), JSON.stringify(record)).not.toContain(pan);
    }
  });
});
