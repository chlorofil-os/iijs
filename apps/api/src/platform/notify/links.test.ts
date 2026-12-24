// AP-13 notify, links in an SMS (specs/16 "## AP-13" behaviour 2): any URL in an SMS is on the
// whitelisted domain, the app's public origin. Every value is a fixture.
import { describe, expect, it } from "vitest";
import { checkSmsLinks } from "./links.js";
import { NotifyError } from "./types.js";

const ORIGIN = "https://calc.example.in";

function refused(vars: Record<string, string>): NotifyError | undefined {
  try {
    checkSmsLinks(vars, ORIGIN);
    return undefined;
  } catch (error) {
    return error instanceof NotifyError ? error : undefined;
  }
}

describe("checkSmsLinks", () => {
  it("passes variables without a link: references, amounts, dates and statuses", () => {
    expect(() =>
      checkSmsLinks({ policy_reference: "POL-2026-000123", amount: "12500.50", due_on: "2026-12-31", status: "suspended", otp: "482913" }, ORIGIN),
    ).not.toThrow();
  });

  it("passes a link on the public origin, with a path and a query", () => {
    expect(() => checkSmsLinks({ url: "https://calc.example.in/s/abc123?x=1" }, ORIGIN)).not.toThrow();
    expect(() => checkSmsLinks({ url: "Open https://CALC.example.in/statements." }, ORIGIN)).not.toThrow();
  });

  it.each([
    ["another host", "https://evil.example.com/x"],
    ["a sub-domain of the origin", "https://www.calc.example.in/x"],
    ["the origin as a prefix of another host", "https://calc.example.in.evil.example.com/x"],
    ["credentials before another host", "https://calc.example.in@evil.example.com/x"],
    ["another scheme", "http://calc.example.in/x"],
    ["another port", "https://calc.example.in:8443/x"],
    ["no scheme", "calc.example.in/x"],
    ["a bare host name", "see www.example.com today"],
  ])("refuses a link with %s", (_case, value) => {
    const error = refused({ policy_reference: "POL-1", url: value });
    expect(error?.kind).toBe("link_not_allowed");
    // The message names the variable, never its value.
    expect(error?.message).toContain("url");
    expect(error?.message).not.toContain("evil");
  });
});
