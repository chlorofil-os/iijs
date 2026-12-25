// @vitest-environment jsdom
// WEB-07 desk tests (specs/19 "## WEB-07"): the `statement` card's full view reads whose statement it is, the statement and
// the commission entries through the domain API, and stores the totals it read through `refresh` only; a 403 or 404 shows
// "not available" and leaves the card's cache as it was. The type sits on the partner's desk beside pinned policies, and is
// never copied. `fetch` is stubbed: no server.
import { type FullContext, getCardType } from "@chlorofil-os/core";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../../strings";
import { operationCards, registerOperationTypes } from "../operations";
import type { StatementData } from "./data";
import { registerStatementType, STATEMENT_TYPE } from "./index";
import { readOf, StatementView } from "./view";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOTALS = { commission_amount: "12000.00", gst_amount: "2160.00", tds_amount: "600.00", payable_amount: "13560.00", paid_amount: "0.00", outstanding_amount: "13560.00", owed_again_amount: "0.00" };

/** A loaded runner can take more than vi.waitFor's 1 s default to finish the fetch chain. */
const WAIT = { timeout: 10_000 };

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": status < 400 ? "application/json" : "application/problem+json" } });

/** Answers by path; `statement` is what GET …/statement answers. */
function serve(statement: () => Response, me: object = { user_id: "u-1", roles: ["partner"], partner_id: "partner-1" }) {
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input), "http://app.test");
    if (url.pathname === "/api/v1/me") return json(200, me);
    if (url.pathname === "/api/v1/me/capabilities") return json(200, { modules: ["commissions"], quote_conversion: false });
    if (/^\/api\/v1\/partners\/[^/]+\/statement$/.test(url.pathname)) return statement();
    if (url.pathname === "/api/v1/commission-entries") return json(200, { data: [], meta: { next: null } });
    return json(404, { type: "about:blank", status: 404, title: "Not found" });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const paths = (fetchMock: ReturnType<typeof serve>) => fetchMock.mock.calls.map(([input]) => new URL(String(input), "http://app.test"));

function contextOf(data: StatementData) {
  const callAction = vi.fn((_name: string, _args: unknown) => ({ ok: true }));
  return { ctx: { id: "card-1", data, readOnly: false, callAction } as unknown as FullContext<StatementData>, callAction };
}

let root: Root | undefined;
let host: HTMLElement = document.body;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  root = undefined;
  vi.unstubAllGlobals();
});

const show = (ctx: FullContext<StatementData>) => act(() => root?.render(<StatementView ctx={ctx} />));

describe("the statement view", () => {
  it("reads the signed-in partner's statement and entries, and stores the totals through refresh", async () => {
    const fetchMock = serve(() => json(200, { totals: TOTALS, payments: [] }));
    const { ctx, callAction } = contextOf({ partnerId: "", period: { from: "", to: "" } });
    show(ctx);
    await vi.waitFor(() => expect(callAction).toHaveBeenCalledTimes(1), WAIT);
    const [name, args] = callAction.mock.calls[0] ?? [];
    expect(name).toBe("refresh");
    expect(args).toMatchObject({ partnerId: "partner-1", commissionPayable: "13560.00", tds: "600.00", gst: "2160.00" });
    const statement = paths(fetchMock).find((url) => url.pathname === "/api/v1/partners/partner-1/statement");
    expect(statement?.searchParams.get("from")).toMatch(/^\d{4}-04-01$/);
    await vi.waitFor(() => expect(paths(fetchMock).some((url) => url.pathname === "/api/v1/commission-entries")).toBe(true), WAIT);
    expect(host.textContent).toContain(t("statement.title"));
  });

  it("asks nothing about who is signed in when the card holds its partner, and reads the card's period", async () => {
    const fetchMock = serve(() => json(200, { totals: TOTALS, payments: [] }));
    const { ctx, callAction } = contextOf({ partnerId: "partner-1", period: { from: "2026-11-01", to: "2026-11-30" } });
    show(ctx);
    await vi.waitFor(() => expect(callAction).toHaveBeenCalledTimes(1), WAIT);
    expect(paths(fetchMock).some((url) => url.pathname === "/api/v1/me")).toBe(false);
    const statement = paths(fetchMock).find((url) => url.pathname.endsWith("/statement"));
    expect([statement?.searchParams.get("from"), statement?.searchParams.get("to")]).toEqual(["2026-11-01", "2026-11-30"]);
  });

  it.each([403, 404])("shows not available on a %i and keeps the card's cache", async (status) => {
    serve(() => json(status, { type: "about:blank", status, title: "No", code: status === 403 ? "forbidden" : "not_found" }));
    const { ctx, callAction } = contextOf({ partnerId: "partner-1", period: { from: "2026-04-01", to: "2026-12-25" }, cached: { commissionPayable: "1.00", tds: "0.00", gst: "0.18", fetchedAt: "2026-12-01T00:00:00.000Z" } });
    show(ctx);
    await vi.waitFor(() => expect(host.textContent).toContain(t("statement.notAvailable")), WAIT);
    expect(callAction).not.toHaveBeenCalled();
  });

  it("shows not available to someone who is no partner", async () => {
    const fetchMock = serve(() => json(200, { totals: TOTALS, payments: [] }), { user_id: "u-2", roles: ["operations"], partner_id: null });
    const { ctx, callAction } = contextOf({ partnerId: "", period: { from: "", to: "" } });
    show(ctx);
    await vi.waitFor(() => expect(host.textContent).toContain(t("statement.notAvailable")), WAIT);
    expect(paths(fetchMock).some((url) => url.pathname.endsWith("/statement"))).toBe(false);
    expect(callAction).not.toHaveBeenCalled();
  });

  it("takes the clock in the view, not in the action", () => {
    const read = readOf("partner-1", { from: "2026-04-01", to: "2026-12-25" }, { totals: TOTALS, payments: [] }, new Date("2026-12-25T10:00:00.000Z"));
    expect(read).toEqual({ partnerId: "partner-1", from: "2026-04-01", to: "2026-12-25", commissionPayable: "13560.00", tds: "600.00", gst: "2160.00", fetchedAt: "2026-12-25T10:00:00.000Z" });
  });
});

describe("the desk's card types", () => {
  it("puts a statement and pinned policies on the desk, and never copies a statement", () => {
    registerOperationTypes();
    registerStatementType();
    const desk = getCardType("desk");
    expect(desk?.acceptsChildren).toEqual(expect.arrayContaining([STATEMENT_TYPE, "policy-ref", "policy-list", "commission", "note", "link", "trash"]));
    const statement = getCardType(STATEMENT_TYPE);
    expect(statement?.allowedParents).toEqual(["desk"]);
    expect(statement?.acceptsChildren).toBe(false);
    expect(statement?.controls?.copy).toBe("never");
    expect(statement?.onDelete).toBeUndefined();
    expect(getCardType("policy-ref")?.allowedParents).toContain("desk");
    expect(getCardType("policy-ref")?.controls?.copy).toBe("never");
  });

  it("gives a partner's desk one statement card beside its tools; staff get none", () => {
    const desk = operationCards(["partner"]).find((card) => card.type === "desk");
    expect(desk?.children?.map((card) => card.type)).toContain(STATEMENT_TYPE);
    expect(operationCards(["operations"]).some((card) => card.type === "desk")).toBe(false);
  });
});
