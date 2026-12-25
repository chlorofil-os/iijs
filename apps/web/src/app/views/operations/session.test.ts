// @vitest-environment jsdom
// WEB-08: the operation cards share one read of `/me` and `/me/capabilities`: cards opened within the TTL reuse it, a later
// card reads again, a failed read is not kept, and switching a module drops it. `fetch` is stubbed: no server.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetSession, loadSession, SESSION_TTL_MS } from "./session";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": status < 400 ? "application/json" : "application/problem+json" } });

function serve(meStatus = 200) {
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input), "http://app.test");
    if (url.pathname === "/api/v1/me") return meStatus === 200 ? json(200, { user_id: "u-1", roles: ["operations"], partner_id: null }) : json(meStatus, { type: "about:blank", status: meStatus, title: "Failed" });
    if (url.pathname === "/api/v1/me/capabilities") return json(200, { modules: ["quotations"], quote_conversion: true });
    return json(404, { type: "about:blank", status: 404, title: "Not found" });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const reads = (fetchMock: ReturnType<typeof serve>) => fetchMock.mock.calls.filter(([input]) => new URL(String(input), "http://app.test").pathname === "/api/v1/me").length;

describe("loadSession", () => {
  beforeEach(() => forgetSession());
  afterEach(() => vi.unstubAllGlobals());

  it("serves the cards opened within the TTL from one read", async () => {
    const fetchMock = serve();
    let now = 1_000;
    const clock = () => now;
    const [a, b] = await Promise.all([loadSession(clock), loadSession(clock)]);
    now += SESSION_TTL_MS - 1;
    const c = await loadSession(clock);
    expect(reads(fetchMock)).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(a).toBe(b);
    expect(c).toBe(a);
    expect(a.has("operations")).toBe(true);
    expect(a.has("finance")).toBe(false);
    expect(a.modules).toEqual(["quotations"]);
    expect(a.canConvert).toBe(true);
  });

  it("reads again once the TTL has passed", async () => {
    const fetchMock = serve();
    let now = 1_000;
    await loadSession(() => now);
    now += SESSION_TTL_MS;
    await loadSession(() => now);
    expect(reads(fetchMock)).toBe(2);
  });

  it("does not keep a failed read", async () => {
    serve(500);
    await expect(loadSession(() => 1_000)).rejects.toBeDefined();
    const fetchMock = serve();
    await expect(loadSession(() => 1_001)).resolves.toMatchObject({ modules: ["quotations"] });
    expect(reads(fetchMock)).toBe(1);
  });

  it("reads again after forgetSession, as after a module is switched", async () => {
    const fetchMock = serve();
    await loadSession(() => 1_000);
    forgetSession();
    await loadSession(() => 1_001);
    expect(reads(fetchMock)).toBe(2);
  });
});
