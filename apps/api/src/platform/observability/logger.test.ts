// AP-15 observability, logger (specs/16 "## AP-15", behaviour 1 and LLD tests): JSON logs with
// request_id, actor kind and user id; a log line can never contain a 6-digit OTP field or a
// full PAN. Doc 20 §8: structured JSON to stdout, trace id in logs. Every value is a fixture.
import { afterEach, describe, expect, it, vi } from "vitest";
import { logger } from "./index.js";
import type { Logger } from "./index.js";
import { createLogger } from "./logger.js";

const MOBILE = "9876543210";
const EMAIL = "asha.verma@example.in";
const PAN = "ABCPE1234F";
const OTP = "482913";
const REQUEST_ID = "0b8f6c1e-7a52-4d0b-9c3e-919876543210";
const USER_ID = "5d1c2b3a-0f9e-4d8c-b7a6-123456789012";
const NOW = "2026-12-11T10:15:30.123Z";

interface Capture {
  log: Logger;
  lines: string[];
  records(): Array<Record<string, unknown>>;
}

function capture(traceId?: string): Capture {
  const lines: string[] = [];
  const log = createLogger({
    write: (line) => {
      lines.push(line);
    },
    now: () => new Date(NOW),
    traceId: () => traceId,
  });
  return { log, lines, records: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("log line", () => {
  it("is one JSON object per line with time, level, msg and the fields", () => {
    const { log, lines, records } = capture();
    log.info("quote calculated", { route: "/api/v1/quotes/calculate", status: 200, duration_ms: 142 });
    expect(lines).toHaveLength(1);
    expect(lines[0]?.endsWith("\n")).toBe(true);
    expect(lines[0]?.slice(0, -1)).not.toContain("\n");
    expect(records()[0]).toEqual({
      time: NOW,
      level: "info",
      msg: "quote calculated",
      route: "/api/v1/quotes/calculate",
      status: 200,
      duration_ms: 142,
    });
    expect(Object.keys(records()[0] ?? {}).slice(0, 3)).toEqual(["time", "level", "msg"]);
  });

  it("has the three levels", () => {
    const { log, records } = capture();
    log.info("a");
    log.warn("b");
    log.error("c");
    expect(records().map((record) => [record.level, record.msg])).toEqual([
      ["info", "a"],
      ["warn", "b"],
      ["error", "c"],
    ]);
  });

  it("keeps a multi-line message on one line", () => {
    const { log, lines, records } = capture();
    log.error("first\nsecond");
    expect(lines).toHaveLength(1);
    expect(lines[0]?.slice(0, -1)).not.toContain("\n");
    expect(records()[0]?.msg).toBe("first\nsecond");
  });

  it("fields cannot replace time, level or msg", () => {
    const { log, records } = capture();
    log.warn("real", { time: "1999-01-01T00:00:00.000Z", level: "info", msg: "forged" });
    expect(records()[0]).toEqual({ time: NOW, level: "warn", msg: "real" });
  });

  it("carries the trace id when a span is active, and none otherwise", () => {
    const traced = capture("4bf92f3577b34da6a3ce929d0e0e4736");
    traced.log.info("traced", { trace_id: "forged" });
    expect(traced.records()[0]?.trace_id).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    const plain = capture();
    plain.log.info("plain");
    expect(plain.records()[0]).not.toHaveProperty("trace_id");
  });
});

describe("child", () => {
  it("puts request_id, actor kind and user id on every line", () => {
    const { log, records } = capture();
    const request = log.child({ request_id: REQUEST_ID, actor_kind: "partner", user_id: USER_ID });
    request.info("policy booked", { status: 201 });
    request.error("payout failed");
    for (const record of records()) {
      expect(record).toMatchObject({ request_id: REQUEST_ID, actor_kind: "partner", user_id: USER_ID });
    }
    expect(records()[0]?.status).toBe(201);
  });

  it("adds to its parent and leaves the parent as it was", () => {
    const { log, records } = capture();
    const request = log.child({ request_id: REQUEST_ID });
    const unit = request.child({ unit: "QUO-01" });
    unit.info("from the unit");
    request.info("from the request");
    log.info("from the root");
    expect(records()[0]).toMatchObject({ request_id: REQUEST_ID, unit: "QUO-01" });
    expect(records()[1]).toMatchObject({ request_id: REQUEST_ID });
    expect(records()[1]).not.toHaveProperty("unit");
    expect(records()[2]).not.toHaveProperty("request_id");
  });

  it("a field of the call wins over the same field of the child", () => {
    const { log, records } = capture();
    log.child({ status: 0, route: "/a" }).info("done", { status: 204 });
    expect(records()[0]).toMatchObject({ status: 204, route: "/a" });
  });

  it("masks the fields a child was given: never a name or a contact", () => {
    const { log, lines } = capture();
    log.child({ user_id: USER_ID, full_name: "Asha Verma", mobile_number: MOBILE, email_address: EMAIL }).info("signed in");
    expect(lines[0]).toContain(USER_ID);
    expect(lines[0]).not.toContain("Asha");
    expect(lines[0]).not.toContain(MOBILE);
    expect(lines[0]).not.toContain(EMAIL);
  });
});

describe("masking", () => {
  it("masks fields by key and by pattern, and the message by pattern", () => {
    const { log, records } = capture();
    log.info(`OTP ${OTP} sent to ${MOBILE}`, { mobile_number: MOBILE, pan: PAN, detail: `mailed ${EMAIL}`, otp: OTP });
    expect(records()[0]).toEqual({
      time: NOW,
      level: "info",
      msg: "OTP [code] sent to [mobile]",
      mobile_number: "[mobile]",
      pan: "[pan]",
      detail: "mailed [email]",
      otp: "[redacted]",
    });
  });

  it.each<[string, string, Record<string, unknown>]>([
    ["an otp field", "otp sent", { otp: OTP }],
    ["a numeric otp field", "otp sent", { otp: Number(OTP) }],
    ["a code field", "otp checked", { code: OTP }],
    ["a numeric code field", "otp checked", { code: Number(OTP) }],
    ["a nested field", "otp checked", { challenge: { secret: OTP, attempt: { input: OTP } } }],
    ["a list", "otp checked", { tried: [OTP, OTP] }],
    ["the message", `otp ${OTP} rejected`, {}],
    ["an error", "send failed", { err: new Error(`provider refused code ${OTP}`) }],
    ["a provider payload", "send failed", { payload: `{"template":"login","var1":"${OTP}"}` }],
    ["a url", "callback", { url: `/auth/verify?otp=${OTP}&purpose=login` }],
  ])("a line never contains a 6-digit OTP: %s", (_name, msg, fields) => {
    const { log, lines } = capture();
    log.child(fields).warn(msg, fields);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(OTP);
  });

  it.each<[string, string, Record<string, unknown>]>([
    ["a pan field", "kyc saved", { pan: PAN }],
    ["a camel-case field", "kyc saved", { panNumber: PAN }],
    ["any other field", "kyc saved", { input: PAN }],
    ["a nested field", "kyc saved", { kyc: { values: { id_number: PAN } } }],
    ["the message", `duplicate PAN ${PAN}`, {}],
    ["lower case", "kyc saved", { input: PAN.toLowerCase() }],
    ["an error", "kyc failed", { err: new Error(`duplicate key (pan_hash)=(${PAN})`) }],
    ["a GSTIN that embeds it", "invoice", { supplier: `21${PAN}1Z5` }],
  ])("a line never contains a full PAN: %s", (_name, msg, fields) => {
    const { log, lines } = capture();
    log.child(fields).error(msg, fields);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.toUpperCase()).not.toContain(PAN);
  });
});

describe("no errors", () => {
  it("logs a record it cannot serialise as a plain line instead of throwing", () => {
    const { log, lines, records } = capture();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const throwing = {
      get boom(): string {
        throw new Error("getter");
      },
    };
    expect(() => {
      log.info("circular", { circular });
      log.info("throwing", { throwing });
      log.info("bigint", { big: 12345678901234567890n });
    }).not.toThrow();
    expect(lines).toHaveLength(3);
    expect(records().map((record) => record.msg)).toEqual(["circular", "throwing", "bigint"]);
  });

  it("does not throw when the fields object itself cannot be read", () => {
    const { log, lines, records } = capture();
    const fields = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("ownKeys");
        },
      },
    );
    expect(() => log.error("unreadable", fields)).not.toThrow();
    expect(lines).toHaveLength(1);
    expect(records()[0]).toMatchObject({ time: NOW, level: "error" });
  });

  it("does not throw when the output cannot be written", () => {
    const log = createLogger({
      write: () => {
        throw new Error("EPIPE");
      },
      now: () => new Date(NOW),
      traceId: () => undefined,
    });
    expect(() => log.info("lost")).not.toThrow();
  });
});

describe("the exported logger", () => {
  it("writes masked JSON lines to stdout", () => {
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
    logger.child({ request_id: REQUEST_ID }).info(`sent to ${MOBILE}`, { pan: PAN });
    vi.restoreAllMocks();
    expect(written).toHaveLength(1);
    const record = JSON.parse(written[0] ?? "") as Record<string, unknown>;
    expect(record).toMatchObject({ level: "info", msg: "sent to [mobile]", request_id: REQUEST_ID, pan: "[pan]" });
    expect(typeof record.time).toBe("string");
    expect(new Date(String(record.time)).toISOString()).toBe(record.time);
  });
});
