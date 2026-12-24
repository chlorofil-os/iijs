// AP-13 notify, the SMTP adapter (specs/16 "## AP-13" behaviours 5 and 7): the transport options
// come from the AP-01 `SMTP_URL` and cannot be lowered by its query; a send has a deadline. No
// network: nodemailer is a captured fake. Every value is a fixture.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Secret } from "../../config/index.js";
import { smtpEmailProvider, smtpTransportOptions } from "./email.js";

const mail = vi.hoisted(() => ({ options: [] as unknown[], hang: false }));
vi.mock("nodemailer", () => ({
  default: {
    createTransport: (options: unknown) => {
      mail.options.push(options);
      return {
        sendMail: () => (mail.hang ? new Promise(() => undefined) : Promise.resolve({ messageId: "<m-1@mail.example.in>" })),
      };
    },
  },
}));

const TIMEOUT_MS = 5_000;
const TEMPLATE = { kind: "otp", subject: "Your sign-in code", text: "Your sign-in code is 482913.", html: "<p>Your sign-in code is 482913.</p>" } as const;

beforeEach(() => {
  mail.options = [];
  mail.hang = false;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("smtpTransportOptions", () => {
  it("upgrades smtp:// with STARTTLS required, verified certificates and TLS 1.2 at least, on port 587 by default", () => {
    const options = smtpTransportOptions(new Secret("smtp://mailer%40example.in:fixture%2Fpw@mail.example.in"), TIMEOUT_MS);
    expect(options).toEqual({
      host: "mail.example.in",
      port: 587,
      secure: false,
      requireTLS: true,
      ignoreTLS: false,
      tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
      auth: { user: "mailer@example.in", pass: "fixture/pw" },
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: TIMEOUT_MS,
      dnsTimeout: TIMEOUT_MS,
    });
  });

  it("is TLS from the first byte for smtps://, on port 465 by default or the port of the URL", () => {
    expect(smtpTransportOptions(new Secret("smtps://mail.example.in"), TIMEOUT_MS)).toMatchObject({ port: 465, secure: true, requireTLS: false });
    expect(smtpTransportOptions(new Secret("smtps://mail.example.in:2465"), TIMEOUT_MS).port).toBe(2465);
  });

  it("sends no credentials when the URL has none", () => {
    expect(smtpTransportOptions(new Secret("smtp://mail.example.in:25"), TIMEOUT_MS)).not.toHaveProperty("auth");
  });

  it("ignores query parameters that would lower TLS or the timeouts", () => {
    const options = smtpTransportOptions(
      new Secret("smtp://mail.example.in?ignoreTLS=true&requireTLS=false&tls.rejectUnauthorized=false&connectionTimeout=600000"),
      TIMEOUT_MS,
    );
    expect(options).toMatchObject({ requireTLS: true, ignoreTLS: false, tls: { rejectUnauthorized: true }, connectionTimeout: TIMEOUT_MS });
  });

  it("refuses a URL that is not smtp:// or smtps://, without echoing it", () => {
    let error: unknown;
    try {
      smtpTransportOptions(new Secret("http://mailer:fixture-pw@mail.example.in"), TIMEOUT_MS);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toMatchObject({ kind: "provider_not_configured" });
    expect(JSON.stringify(error) + String(error)).not.toContain("fixture-pw");
  });
});

describe("smtpEmailProvider", () => {
  it("builds the transport from those options and returns the message id", async () => {
    const provider = smtpEmailProvider(new Secret("smtps://mail.example.in"), "no-reply@mail.example.in", TIMEOUT_MS);
    expect(mail.options).toEqual([smtpTransportOptions(new Secret("smtps://mail.example.in"), TIMEOUT_MS)]);
    await expect(provider.send("asha.verma@example.in", TEMPLATE, {})).resolves.toEqual({ provider: "smtp", messageId: "<m-1@mail.example.in>" });
  });

  it("fails a send that does not finish within the timeout, as provider_failed", async () => {
    vi.useFakeTimers();
    mail.hang = true;
    const provider = smtpEmailProvider(new Secret("smtps://mail.example.in"), "no-reply@mail.example.in", TIMEOUT_MS);
    const sent = provider.send("asha.verma@example.in", TEMPLATE, {});
    const outcome = expect(sent).rejects.toMatchObject({ kind: "provider_failed" });
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    await outcome;
  });
});
