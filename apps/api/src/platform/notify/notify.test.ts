// AP-13 notify (specs/16 "## AP-13" LLD tests): fake providers capture messages; the WhatsApp
// path passes only the code; a disabled email OTP is refused; no secret in logs. No database and
// no network: the provider HTTP calls go to a captured fake `fetch`, SMTP to a captured fake
// nodemailer transport, jobs and events to in-memory fakes. Every value is a fixture.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Secret } from "../config/index.js";
import type { Config } from "../config/index.js";
import type { Db } from "../db/index.js";
import type { DomainEventName, EventHandler, Events } from "../events/index.js";
import { SYSTEM_ACTOR } from "../jobs/index.js";
import type { JobContext, Jobs, QueueDef } from "../jobs/index.js";
import { metrics } from "../observability/index.js";
import type { Logger } from "../observability/index.js";
import type { Settings } from "../settings/index.js";
import { createNotify, NotifyError } from "./index.js";
import type { InAppMessage, Notify, NotifyMessage } from "./index.js";

// ---- fake SMTP transport (nodemailer is the SMTP adapter's only way out)

const mail = vi.hoisted(() => ({ sent: [] as Array<Record<string, unknown>>, fail: false }));
vi.mock("nodemailer", () => ({
  default: {
    createTransport: () => ({
      sendMail: async (message: Record<string, unknown>) => {
        if (mail.fail) throw new Error(`550 mailbox ${String(message.to)} unavailable`);
        mail.sent.push(message);
        return { messageId: `<m-${String(mail.sent.length)}@mail.example.in>` };
      },
    }),
  },
}));

// ---- fixtures

const MOBILE = "+919876543210";
const NATIONAL = "9876543210";
const EMAIL = "asha.verma@example.in";
const CODE = "482913";
const AUTH_KEY = "fixture-msg91-key-5521";
const SMTP_PASSWORD = "fixture-smtp-pw-88";
const USER_ID = "5d1c2b3a-0f9e-4d8c-b7a6-123456789012";
const PARTNER_ID = "7a1c2b3a-0f9e-4d8c-b7a6-123456789012";
const ORIGIN = "https://calc.example.in";

// ---- fake HTTP (MSG91)

interface Call {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

let calls: Call[] = [];
let httpStatus = 200;

function fakeFetch(): void {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    const answer = httpStatus === 200 ? { type: "success", request_id: "req-0001" } : { type: "error", message: `invalid number ${NATIONAL}` };
    return new Response(JSON.stringify(answer), { status: httpStatus, headers: { "content-type": "application/json" } });
  });
}

// ---- captured logger

let lines: Array<{ level: string; msg: string; fields: Record<string, unknown> }> = [];

function captureLogger(bound: Record<string, unknown> = {}): Logger {
  const at = (level: string) => (msg: string, fields?: Record<string, unknown>) => void lines.push({ level, msg, fields: { ...bound, ...fields } });
  return { info: at("info"), warn: at("warn"), error: at("error"), child: (fields) => captureLogger({ ...bound, ...fields }) };
}

const logText = (): string => JSON.stringify(lines);

// ---- settings, jobs and events fakes

let stored: Record<string, unknown> = {};

const settings: Settings = {
  getSetting: (async (def: { key: string; fallback: unknown }) => (Object.hasOwn(stored, def.key) ? stored[def.key] : def.fallback)) as unknown as Settings["getSetting"],
  setSetting: async () => undefined,
  listSettings: async () => [],
  clearCache: () => undefined,
};

let queues: Map<string, QueueDef<object>>;
let enqueued: Array<{ trx: Db | null; queue: string; payload: object }>;

function fakeJobs(): Jobs {
  return {
    defineQueue: <P extends object>(def: QueueDef<P>) => {
      queues.set(def.name, def as unknown as QueueDef<object>);
      return def;
    },
    enqueue: async <P extends object>(trx: Db | null, queue: QueueDef<P>, payload: P) => {
      enqueued.push({ trx, queue: queue.name, payload: queue.schema.parse(payload) });
      return `job-${String(enqueued.length)}`;
    },
    latestState: async () => null,
    schedule: () => undefined,
    start: async () => undefined,
    startWorkers: async () => undefined,
    stop: async () => undefined,
  };
}

let subscribed: Map<string, { handlerName: string; fn: EventHandler<DomainEventName> }>;

const events: Events = {
  publish: async () => "event-1",
  subscribe: (name, handlerName, fn) => void subscribed.set(name, { handlerName, fn: fn as unknown as EventHandler<DomainEventName> }),
};

const TRX = { fake: "trx" } as unknown as Db;

function jobContext(): JobContext {
  return {
    jobId: "job-1",
    queue: "notify.deliver",
    retryCount: 0,
    signal: new AbortController().signal,
    actor: SYSTEM_ACTOR,
    withTransaction: async (fn) => fn(TRX),
    logger: captureLogger({ queue: "notify.deliver" }),
  };
}

// ---- configs

type Env = Config["env"];

function config(otp: "console" | "msg91", email: "console" | "smtp", env: Env = "staging"): Config {
  return {
    env,
    http: { publicOrigin: ORIGIN },
    notify: {
      otp: otp === "console" ? { driver: "console" } : { driver: "msg91", authKey: new Secret(AUTH_KEY), dltEntityId: "1101000000000000001", wabaId: "100000000000001" },
      email: email === "console" ? { driver: "console" } : { driver: "smtp", url: new Secret(`smtps://mailer:${SMTP_PASSWORD}@mail.example.in:465`) },
    },
  } as unknown as Config;
}

const MSG91_SETTINGS = {
  "notifications.otp_provider": {
    provider: "msg91",
    sender: "919000000001",
    templates: { sms_otp: "65f0c0ffee0000000000otp1", whatsapp_otp: "calc_auth_otp", sms_policy_booked: "65f0c0ffee0000000000pb01" },
  },
  "notifications.email_provider": { provider: "smtp", sender: "no-reply@mail.example.in", templates: {} },
};

function build(cfg: Config): Notify {
  return createNotify({ config: cfg, settings, jobs: fakeJobs(), events, log: captureLogger() });
}

function otpCount(outcome: "sent" | "failed"): number {
  const match = new RegExp(`calc_otp_total\\{outcome="${outcome}"\\} (\\d+)`).exec(metrics.render());
  return Number(match?.[1] ?? 0);
}

beforeEach(() => {
  calls = [];
  httpStatus = 200;
  lines = [];
  stored = { ...MSG91_SETTINGS };
  queues = new Map();
  enqueued = [];
  subscribed = new Map();
  mail.sent = [];
  mail.fail = false;
  fakeFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------- OTP over SMS

describe("SMS OTP", () => {
  it("goes to the provider as the DLT template of the settings with the code as its tagged variable", async () => {
    const notify = build(config("msg91", "smtp"));
    await notify.sendOtp("sms", MOBILE, CODE);
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call?.url.startsWith("https://")).toBe(true);
    expect(call?.headers.authkey).toBe(AUTH_KEY);
    expect(call?.body).toEqual({ template_id: "65f0c0ffee0000000000otp1", short_url: "0", recipients: [{ mobiles: "919876543210", otp: CODE }] });
  });

  it("is refused when the settings name no SMS template", async () => {
    stored = { ...MSG91_SETTINGS, "notifications.otp_provider": { provider: "msg91", templates: {} } };
    const notify = build(config("msg91", "smtp"));
    await expect(notify.sendOtp("sms", MOBILE, CODE)).rejects.toMatchObject({ kind: "template_missing" });
    expect(calls).toHaveLength(0);
  });

  it("is refused when the provider of the settings has no credentials in the config", async () => {
    const notify = build(config("console", "smtp"));
    await expect(notify.sendOtp("sms", MOBILE, CODE)).rejects.toMatchObject({ kind: "provider_not_configured" });
    expect(calls).toHaveLength(0);
  });

  it("refuses a target that is not E.164", async () => {
    const notify = build(config("msg91", "smtp"));
    await expect(notify.sendOtp("sms", NATIONAL, CODE)).rejects.toMatchObject({ kind: "invalid_target" });
    expect(calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- OTP over WhatsApp

describe("WhatsApp OTP", () => {
  it("passes only the code to the authentication template of the settings, no custom text", async () => {
    const notify = build(config("msg91", "smtp"));
    await notify.sendOtp("whatsapp", MOBILE, CODE);
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call?.url.startsWith("https://")).toBe(true);
    expect(call?.headers.authkey).toBe(AUTH_KEY);
    const payload = (call?.body.payload ?? {}) as { template: { name: string; to_and_components: Array<{ to: string[]; components: Record<string, { value: string }> }> } };
    expect(call?.body.integrated_number).toBe("919000000001");
    expect(payload.template.name).toBe("calc_auth_otp");
    const [recipient, ...more] = payload.template.to_and_components;
    expect(more).toHaveLength(0);
    expect(recipient?.to).toEqual(["919876543210"]);
    // Every supplied component value is the code; nothing else is supplied.
    expect(Object.values(recipient?.components ?? {}).map((component) => component.value)).toEqual([CODE, CODE]);
    // No free text anywhere in the request: the only strings are ids, the number and the code.
    const strings = JSON.stringify(call?.body).match(/"[^"]*"/g) ?? [];
    expect(strings.some((value) => /\s/.test(value))).toBe(false);
  });

  it("is refused when the settings name no WhatsApp sender", async () => {
    stored = { ...MSG91_SETTINGS, "notifications.otp_provider": { provider: "msg91", templates: { whatsapp_otp: "calc_auth_otp" } } };
    const notify = build(config("msg91", "smtp"));
    await expect(notify.sendOtp("whatsapp", MOBILE, CODE)).rejects.toMatchObject({ kind: "provider_not_configured" });
    expect(calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- OTP over email (OQ-38)

describe("email OTP", () => {
  it("is refused while the setting is off (the default), and nothing is sent", async () => {
    const notify = build(config("msg91", "smtp"));
    const failed = otpCount("failed");
    await expect(notify.sendOtp("email", EMAIL, CODE)).rejects.toBeInstanceOf(NotifyError);
    await expect(notify.sendOtp("email", EMAIL, CODE)).rejects.toMatchObject({ kind: "email_otp_disabled" });
    expect(mail.sent).toHaveLength(0);
    expect(calls).toHaveLength(0);
    expect(otpCount("failed")).toBe(failed + 2);
  });

  it("is sent as the otp email when enabled", async () => {
    stored = { ...MSG91_SETTINGS, "notifications.email_otp_enabled": true };
    const notify = build(config("msg91", "smtp"));
    await notify.sendOtp("email", EMAIL, CODE);
    expect(mail.sent).toHaveLength(1);
    const message = mail.sent[0];
    expect(message?.to).toBe(EMAIL);
    expect(message?.from).toBe("no-reply@mail.example.in");
    expect(message?.subject).toBe("Your calc-v2 sign-in code");
    expect(String(message?.text)).toContain(`Your sign-in code is ${CODE}.`);
    expect(String(message?.text)).toContain("It expires in 5 minutes.");
  });
});

// ---------------------------------------------------------------- templated email

describe("sendEmail", () => {
  it("renders the template with the site name and escapes variables in the HTML part", async () => {
    const notify = build(config("msg91", "smtp"));
    const ref = await notify.sendEmail(EMAIL, "invite", { url: "https://app.example.in/invite#t=a<b", days: "7" });
    expect(ref).toEqual({ provider: "smtp", messageId: "<m-1@mail.example.in>" });
    const message = mail.sent[0];
    expect(message?.subject).toBe("You are invited to calc-v2");
    expect(String(message?.text)).toContain("https://app.example.in/invite#t=a<b");
    expect(String(message?.html)).toContain("https://app.example.in/invite#t=a&#60;b");
    expect(String(message?.html)).not.toContain("a<b");
  });

  it("refuses a template whose variable is not supplied", async () => {
    const notify = build(config("msg91", "smtp"));
    await expect(notify.sendEmail(EMAIL, "invite", { days: "7" })).rejects.toMatchObject({ kind: "template_missing" });
    expect(mail.sent).toHaveLength(0);
  });

  it("refuses a target that is not an email address", async () => {
    const notify = build(config("msg91", "smtp"));
    await expect(notify.sendEmail("not-an-address", "invite", { url: "https://app.example.in/i", days: "7" })).rejects.toMatchObject({ kind: "invalid_target" });
    expect(mail.sent).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- failures are metered

describe("provider failure", () => {
  it("of an OTP send is a NotifyError, metered as failed and logged for alerting without the target", async () => {
    httpStatus = 400;
    const notify = build(config("msg91", "smtp"));
    const failed = otpCount("failed");
    await expect(notify.sendOtp("sms", MOBILE, CODE)).rejects.toMatchObject({ kind: "provider_failed" });
    expect(otpCount("failed")).toBe(failed + 1);
    const alert = lines.find((line) => line.level === "error" && line.msg === "otp send failed");
    expect(alert?.fields).toMatchObject({ channel: "sms", error_kind: "provider_failed" });
    // The provider's body echoed the number; neither the error nor the log carries it.
    await notify.sendOtp("sms", MOBILE, CODE).catch((error: unknown) => {
      expect(String((error as Error).message)).not.toContain(NATIONAL);
    });
  });

  it("a sent OTP is metered as sent", async () => {
    const notify = build(config("msg91", "smtp"));
    const sent = otpCount("sent");
    await notify.sendOtp("whatsapp", MOBILE, CODE);
    expect(otpCount("sent")).toBe(sent + 1);
  });
});

// ---------------------------------------------------------------- no secret in logs

describe("logs", () => {
  it("never hold the target, the code or a credential, on success or failure, on any channel", async () => {
    stored = { ...MSG91_SETTINGS, "notifications.email_otp_enabled": true };
    const notify = build(config("msg91", "smtp"));
    await notify.sendOtp("sms", MOBILE, CODE);
    await notify.sendOtp("whatsapp", MOBILE, CODE);
    await notify.sendOtp("email", EMAIL, CODE);
    httpStatus = 500;
    mail.fail = true;
    await notify.sendOtp("sms", MOBILE, CODE).catch(() => undefined);
    await notify.sendOtp("email", EMAIL, CODE).catch(() => undefined);
    expect(lines.length).toBeGreaterThanOrEqual(5);
    const text = logText();
    for (const secret of [NATIONAL, MOBILE, EMAIL, "asha.verma", CODE, AUTH_KEY, SMTP_PASSWORD]) expect(text).not.toContain(secret);
    // The target is masked, not dropped.
    expect(lines.find((line) => line.msg === "otp sent")?.fields.to).toBe("********10");
  });

  it("of the console adapters hold the masked target and the template only, also in development", async () => {
    stored = { "notifications.email_otp_enabled": true };
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const notify = build(config("console", "console", "development"));
    await notify.sendOtp("sms", MOBILE, CODE);
    await notify.sendOtp("whatsapp", MOBILE, CODE);
    await notify.sendOtp("email", EMAIL, CODE);
    const text = logText();
    for (const secret of [NATIONAL, MOBILE, EMAIL, CODE]) expect(text).not.toContain(secret);
    expect(lines.filter((line) => line.msg.startsWith("console ")).map((line) => line.fields.to)).toEqual(["********10", "********10", "********in"]);
    // Outside development the console adapters do not show the content at all.
    stdout.mockClear();
    const quiet = build(config("console", "console", "staging"));
    await quiet.sendOtp("sms", MOBILE, CODE);
    expect(stdout.mock.calls.some((call) => String(call[0]).includes(CODE))).toBe(false);
  });
});

// ---------------------------------------------------------------- queued notifications

describe("notify", () => {
  const message: NotifyMessage = { userId: USER_ID, kind: "policy_booked", vars: { policy_reference: "POL-2026-000123" } };

  it("is a job with retry and a dead letter, carrying the user id and no contact", async () => {
    const notify = build(config("msg91", "smtp"));
    await notify.notify(TRX, message);
    expect(enqueued).toEqual([{ trx: TRX, queue: "notify.deliver", payload: message }]);
    const queue = queues.get("notify.deliver");
    expect(queue?.retryLimit).toBeGreaterThan(0);
    expect(queue?.deadLetter).toBe("notify.deliver.dead");
    expect(JSON.stringify(enqueued)).not.toContain(EMAIL);
  });

  it("refuses a payload with a contact field or an unknown template", async () => {
    const notify = build(config("msg91", "smtp"));
    await expect(notify.notify(null, { ...message, email: EMAIL } as unknown as NotifyMessage)).rejects.toThrow();
    await expect(notify.notify(null, { ...message, kind: "free_text" } as unknown as NotifyMessage)).rejects.toThrow();
    expect(enqueued).toHaveLength(0);
  });

  it("delivers by email to the contact the resolver gives, in the worker", async () => {
    const notify = build(config("msg91", "smtp"));
    notify.registerContactResolver(async (userId) => (userId === USER_ID ? { email: EMAIL, mobileE164: MOBILE } : null));
    await queues.get("notify.deliver")?.handler(message, jobContext());
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]?.to).toBe(EMAIL);
    expect(String(mail.sent[0]?.text)).toBe("Policy POL-2026-000123 has been booked.");
    expect(logText()).not.toContain(EMAIL);
  });

  it("delivers by SMS through the DLT template sms_<kind>", async () => {
    const notify = build(config("msg91", "smtp"));
    notify.registerContactResolver(async () => ({ mobileE164: MOBILE }));
    await queues.get("notify.deliver")?.handler({ ...message, channel: "sms" }, jobContext());
    expect(calls.map((call) => call.body.template_id)).toEqual(["65f0c0ffee0000000000pb01"]);
    expect(logText()).not.toContain(NATIONAL);
  });

  it("refuses an SMS whose link is off the public origin before it is queued; an app link and an email link pass", async () => {
    const notify = build(config("msg91", "smtp"));
    await expect(notify.notify(TRX, { ...message, channel: "sms", vars: { url: "https://evil.example.com/s/1" } })).rejects.toMatchObject({
      kind: "link_not_allowed",
    });
    expect(enqueued).toHaveLength(0);
    await notify.notify(TRX, { ...message, channel: "sms", vars: { policy_reference: `${ORIGIN}/policies/1` } });
    await notify.notify(TRX, { ...message, vars: { policy_reference: "https://evil.example.com/s/1" } });
    expect(enqueued).toHaveLength(2);
  });

  it("refuses again in the worker an SMS job whose link is off the public origin, and sends nothing", async () => {
    const notify = build(config("msg91", "smtp"));
    notify.registerContactResolver(async () => ({ mobileE164: MOBILE }));
    await expect(queues.get("notify.deliver")?.handler({ ...message, channel: "sms", vars: { policy_reference: "https://evil.example.com/s/1" } }, jobContext())).rejects.toMatchObject({
      kind: "link_not_allowed",
    });
    expect(calls).toHaveLength(0);
  });

  it("throws on a provider failure, so the job is retried and dead-lettered", async () => {
    mail.fail = true;
    const notify = build(config("msg91", "smtp"));
    notify.registerContactResolver(async () => ({ email: EMAIL }));
    await expect(queues.get("notify.deliver")?.handler(message, jobContext())).rejects.toMatchObject({ kind: "provider_failed" });
    expect(logText()).not.toContain(EMAIL);
  });

  it("skips a user without a verified contact", async () => {
    const notify = build(config("msg91", "smtp"));
    notify.registerContactResolver(async () => null);
    await queues.get("notify.deliver")?.handler(message, jobContext());
    expect(mail.sent).toHaveLength(0);
  });

  it("turns a domain event into one job per message in the handler's transaction", async () => {
    const notify = build(config("msg91", "smtp"));
    notify.onEvent("PartnerStatusChanged", async (event) => [
      { userId: USER_ID, kind: "partner_status_changed", vars: { status: event.to } },
    ]);
    const handler = subscribed.get("PartnerStatusChanged");
    expect(handler?.handlerName).toBe("AP-13.notify");
    await handler?.fn({ name: "PartnerStatusChanged", partnerId: PARTNER_ID, from: "active", to: "suspended" } as never, "event-1", jobContext());
    expect(enqueued).toEqual([{ trx: TRX, queue: "notify.deliver", payload: { userId: USER_ID, kind: "partner_status_changed", vars: { status: "suspended" } } }]);
    expect(() => notify.onEvent("PartnerStatusChanged", async () => [])).toThrow(NotifyError);
  });
});

// ---------------------------------------------------------------- the in-app channel (port InAppChannel)

describe("in-app channel", () => {
  const QUEUED = new Date("2026-12-24T05:30:00.000Z");
  const factorAdded: NotifyMessage = { userId: USER_ID, kind: "factor_added", vars: { factor: "Passkey" } };
  const deliver = (message: NotifyMessage, ctx: JobContext = { ...jobContext(), createdAt: QUEUED }) => {
    const handler = queues.get("notify.deliver")?.handler;
    if (handler === undefined) throw new Error("notify.deliver is not defined");
    return handler(message, ctx);
  };

  /** Registers a channel that records what it was handed, and how many emails had left by then. */
  function capture(notify: Notify): Array<{ trx: Db; message: InAppMessage; mailed: number }> {
    const handed: Array<{ trx: Db; message: InAppMessage; mailed: number }> = [];
    notify.registerInApp(async (trx, message) => void handed.push({ trx, message, mailed: mail.sent.length }));
    return handed;
  }

  it("gets the first paragraph of the email, the level of the kind, the job and when it was queued, before the email leaves", async () => {
    const notify = build(config("msg91", "smtp"));
    notify.registerContactResolver(async () => ({ email: EMAIL }));
    const handed = capture(notify);
    await deliver(factorAdded);
    expect(handed).toEqual([
      {
        trx: TRX,
        mailed: 0,
        message: { userId: USER_ID, kind: "factor_added", level: "warning", text: "Added to your account: Passkey.", jobId: "job-1", queuedAt: "2026-12-24T05:30:00.000Z" },
      },
    ]);
    expect(mail.sent).toHaveLength(1);
    expect(JSON.stringify(handed)).not.toContain(EMAIL);
  });

  it("gets the same message on every run of one job, and a failed send still fails the job", async () => {
    mail.fail = true;
    const notify = build(config("msg91", "smtp"));
    notify.registerContactResolver(async () => ({ email: EMAIL }));
    const handed = capture(notify);
    const ctx: JobContext = { ...jobContext(), createdAt: QUEUED };
    await expect(deliver(factorAdded, ctx)).rejects.toMatchObject({ kind: "provider_failed" });
    await expect(deliver(factorAdded, { ...ctx, retryCount: 1 })).rejects.toMatchObject({ kind: "provider_failed" });
    expect(handed).toHaveLength(2);
    expect(handed[1]?.message).toEqual(handed[0]?.message);
  });

  it("gets a notification of a user without a verified email, and none of a user the resolver does not know as active", async () => {
    const other = "6e1c2b3a-0f9e-4d8c-b7a6-123456789012";
    const notify = build(config("msg91", "smtp"));
    notify.registerContactResolver(async (userId) => (userId === USER_ID ? {} : null));
    const handed = capture(notify);
    await deliver({ userId: USER_ID, kind: "payout_paid", vars: { batch_reference: "INV/2026-27/0007", amount: "12500.50" } });
    await deliver({ ...factorAdded, userId: other });
    expect(mail.sent).toHaveLength(0);
    expect(handed.map((entry) => entry.message)).toEqual([
      expect.objectContaining({ userId: USER_ID, kind: "payout_paid", level: "success", text: "Your payout INV/2026-27/0007 of Rs. 12500.50 has been paid. Your statement is available on calc-v2." }),
    ]);
  });

  it("never gets a code, a sign-in link, an invitation or a shared quote", async () => {
    const notify = build(config("msg91", "smtp"));
    notify.registerContactResolver(async () => ({ email: EMAIL }));
    const handed = capture(notify);
    const link = `${ORIGIN}/auth/magic#t=fixture`;
    await deliver({ userId: USER_ID, kind: "otp", vars: { code: CODE, minutes: "5" } });
    await deliver({ userId: USER_ID, kind: "magic_link", vars: { url: link, minutes: "10" } });
    await deliver({ userId: USER_ID, kind: "invite", vars: { url: link, days: "7" } });
    await deliver({ userId: USER_ID, kind: "quote_share", vars: { url: link, until: "2026-12-31" } });
    expect(mail.sent).toHaveLength(4);
    expect(handed).toEqual([]);
  });

  it("gets nothing when the email template cannot be filled, and the SMS still leaves", async () => {
    const notify = build(config("msg91", "smtp"));
    notify.registerContactResolver(async () => ({ mobileE164: MOBILE }));
    const handed = capture(notify);
    await deliver({ userId: USER_ID, kind: "policy_booked", channel: "sms", vars: {} });
    expect(handed).toEqual([]);
    expect(calls.map((call) => call.body.template_id)).toEqual(["65f0c0ffee0000000000pb01"]);
    expect(lines.some((line) => line.level === "warn" && line.msg === "in-app copy skipped: the template was not rendered")).toBe(true);
  });

  it("is registered once", () => {
    const notify = build(config("msg91", "smtp"));
    notify.registerInApp(async () => undefined);
    expect(() => notify.registerInApp(async () => undefined)).toThrow(NotifyError);
  });
});
