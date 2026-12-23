/**
 * TAR-04 bundle (specs/17 "## TAR-04" tests). The cache, the service, the event wiring and the route are driven with
 * fakes (no database); the as-of resolution runs against the migrated and seeded dev database (db/seeds:
 * rate cards RC-2022-23 from 2022-06-01, RC-2024-01 from 2024-01-05, RC-2025-09 from 2025-09-22; guidelines
 * IRDAI-BASE-2022 on [2022-06-01, 2026-12-15), IRDAI-2026-4LAYER from 2026-12-15).
 */
import type { InsurerOverrideCard, RateCard, RegulatoryGuideline } from "@calc-v2/calc-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAccessGuard } from "../../platform/authz/index.js";
import type { Principal } from "../../platform/authz/index.js";
import { loadConfig, type Config } from "../../platform/config/index.js";
import { createDb, type Database } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { API_PREFIX, createApp, ProblemError, type App } from "../../platform/http/index.js";
import type { Logger } from "../../platform/observability/index.js";
import type { Header } from "../card-lifecycle/index.js";
import { builtBundle, createBundleCache, createBundleService, PUBLISH_EVENTS, tariffBundleOf } from "./cache.js";
import { createBundle, today } from "./index.js";
import { supersededOverrides, type PublishedBundle } from "./resolver.js";

const INSURER_A = "0190a6b0-0000-7000-8000-00000000000a";
const INSURER_B = "0190a6b0-0000-7000-8000-00000000000b";

/** A resolver result with a fixed tag and two insurer overrides; the documents are opaque to the cache. */
function published(tag: string, on = "2026-12-21"): PublishedBundle {
  const override = (insurerId: string) => ({ overrideCode: `OV-${insurerId.slice(-1)}`, insurerId, checksum: `c-${insurerId}` });
  return {
    body: {
      on, rate_card: { rateCardCode: "RC-2025-09" }, guideline: { guidelineCode: "IRDAI-2026-4LAYER" },
      insurer_overrides: { [INSURER_A]: override(INSURER_A), [INSURER_B]: override(INSURER_B) },
      ncb_transfer_enabled: false, rate_card_rounding: "LINE_HALF_UP", insurer_rounding: { [INSURER_B]: "LINE_HALF_UP" },
    },
    parsed: {
      rateCard: { rateCardCode: "RC-2025-09" } as unknown as RateCard,
      guideline: { guidelineCode: "IRDAI-2026-4LAYER" } as unknown as RegulatoryGuideline,
      insurerOverrides: {
        [INSURER_A]: override(INSURER_A) as unknown as InsurerOverrideCard,
        [INSURER_B]: override(INSURER_B) as unknown as InsurerOverrideCard,
      },
    },
    tag, rateCardId: "card", guidelineId: "guide", overrideIds: new Map([[INSURER_A, "oa"], [INSURER_B, "ob"]]),
  } as unknown as PublishedBundle;
}

/** A database that never connects: every transaction answers the next queued result. */
function fakeDb(results: (() => unknown)[]) {
  const withTransaction = vi.fn(async () => {
    const next = results.shift();
    if (next === undefined) throw new Error("unexpected database call");
    return next();
  });
  return { db: { withTransaction, withReadonly: vi.fn(), close: vi.fn() } as unknown as Database, withTransaction };
}

/** Events that keep the handlers so a test can deliver one. */
function fakeEvents() {
  type Handler = (event: unknown, eventId: string, ctx: unknown) => Promise<void>;
  const handlers = new Map<string, { handlerName: string; fn: Handler }>();
  const events = {
    publish: vi.fn(),
    subscribe: (name: string, handlerName: string, fn: Handler) => void handlers.set(name, { handlerName, fn }),
  } as unknown as Events;
  return { events, handlers };
}

describe("the process cache", () => {
  /** A loader whose n-th build carries the n-th tag (the last one from then on). */
  function counted(tags: string[]) {
    let builds = 0;
    return vi.fn(async (on: string) => builtBundle(on, published(tags[Math.min(builds++, tags.length - 1)] ?? "none", on)));
  }

  it("builds a date once: the second call does not load again and gets the same entry", async () => {
    const load = counted(["tag-a"]);
    const tagOf = vi.fn(async () => "tag-a");
    const cache = createBundleCache({ load, tagOf, now: () => 0 });
    const first = await cache.get("2026-12-21");
    const second = await cache.get("2026-12-21");
    expect(second).toBe(first);
    expect(load).toHaveBeenCalledTimes(1);
    expect(tagOf).not.toHaveBeenCalled();
  });

  it("shares one build between concurrent callers and keys entries by date", async () => {
    const load = counted(["tag-a"]);
    const cache = createBundleCache({ load, tagOf: async () => "tag-a", now: () => 0 });
    const [a, b] = await Promise.all([cache.get("2026-12-21"), cache.get("2026-12-21")]);
    expect(a).toBe(b);
    await cache.get("2024-06-01");
    expect(load.mock.calls.map(([on]) => on)).toEqual(["2026-12-21", "2024-06-01"]);
  });

  it("drops every entry on invalidate: the next call reloads and carries the new tag", async () => {
    const load = counted(["tag-a", "tag-b"]);
    const cache = createBundleCache({ load, tagOf: async () => "tag-b", now: () => 0 });
    const before = await cache.get("2026-12-21");
    cache.invalidate();
    const after = await cache.get("2026-12-21");
    expect(load).toHaveBeenCalledTimes(2);
    expect(before.resolved.etag).toBe("tag-a");
    expect(after.resolved.etag).toBe("tag-b");
  });

  it("re-checks the stored checksums after the maximum age and rebuilds only when they changed", async () => {
    let clock = 0;
    const tags = ["tag-a"];
    const load = vi.fn(async (on: string) => builtBundle(on, published(tags[0] ?? "", on)));
    const tagOf = vi.fn(async () => tags[0]);
    const cache = createBundleCache({ load, tagOf, maxAgeMs: 1000, now: () => clock });
    const first = await cache.get("2026-12-21");
    clock = 999;
    await cache.get("2026-12-21");
    expect(tagOf).not.toHaveBeenCalled();
    clock = 1000;
    expect(await cache.get("2026-12-21")).toBe(first);
    expect(tagOf).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
    clock = 2000;
    tags[0] = "tag-b";
    expect((await cache.get("2026-12-21")).resolved.etag).toBe("tag-b");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("does not keep a failed build", async () => {
    const load = vi.fn()
      .mockRejectedValueOnce(new ProblemError("no_active_rate_card", 503))
      .mockImplementation(async (on: string) => builtBundle(on, published("tag-a", on)));
    const cache = createBundleCache({ load, tagOf: async () => "tag-a", now: () => 0 });
    await expect(cache.get("2026-12-21")).rejects.toMatchObject({ code: "no_active_rate_card", status: 503 });
    expect((await cache.get("2026-12-21")).resolved.etag).toBe("tag-a");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps a bounded number of dates, least recently used out first", async () => {
    const load = counted(["tag-a"]);
    const cache = createBundleCache({ load, tagOf: async () => "tag-a", maxDates: 2, now: () => 0 });
    await cache.get("2026-12-01");
    await cache.get("2026-12-02");
    await cache.get("2026-12-01");
    await cache.get("2026-12-03");
    await cache.get("2026-12-01");
    expect(load).toHaveBeenCalledTimes(3);
    await cache.get("2026-12-02");
    expect(load).toHaveBeenCalledTimes(4);
  });
});

describe("the service", () => {
  it("drops its cache on each of the three publish events: the next call reloads with a new ETag", async () => {
    const { db, withTransaction } = fakeDb([() => published("tag-a"), () => published("tag-b"), () => published("tag-c"),
      () => published("tag-d")]);
    const { events, handlers } = fakeEvents();
    const { service } = createBundleService({ db, events, cache: { now: () => 0 } });
    expect([...handlers.keys()]).toEqual([...PUBLISH_EVENTS]);
    expect([...handlers.values()].map(h => h.handlerName)).toEqual(["TAR-04.invalidate", "TAR-04.invalidate", "TAR-04.invalidate"]);
    expect(await service.bundleEtag("2026-12-21")).toBe("tag-a");
    expect(await service.bundleEtag("2026-12-21")).toBe("tag-a");
    expect(withTransaction).toHaveBeenCalledTimes(1);
    const tags: string[] = [];
    for (const name of PUBLISH_EVENTS) {
      await handlers.get(name)?.fn({ name }, "event-id", {});
      tags.push(await service.bundleEtag("2026-12-21"));
    }
    expect(tags).toEqual(["tag-b", "tag-c", "tag-d"]);
    expect(withTransaction).toHaveBeenCalledTimes(4);
  });

  it("refuses a malformed date with validation_failed and defaults to today in IST", async () => {
    const { db } = fakeDb([() => published("tag-a", today())]);
    const { service } = createBundleService({ db, cache: { now: () => 0 } });
    for (const bad of ["2024-02-30", "2024-6-1", "today"]) {
      await expect(service.getBundle(bad)).rejects.toMatchObject({ code: "validation_failed", status: 422 });
    }
    expect((await service.getBundle()).on).toBe(today());
  });

  it("serves two overrides of different insurers, and bundleFor picks the insurer's override or none", async () => {
    const { db } = fakeDb([() => published("tag-a")]);
    const { service } = createBundleService({ db, cache: { now: () => 0 } });
    const resolved = await service.getBundle("2026-12-21");
    expect(Object.keys(resolved.insurerOverrides).sort()).toEqual([INSURER_A, INSURER_B]);
    const forB = await service.bundleFor("2026-12-21", INSURER_B);
    expect(forB.insurerOverride).toBe(resolved.insurerOverrides[INSURER_B]);
    expect(forB.insurerRounding).toBe("LINE_HALF_UP");
    expect(forB.rateCard).toBe(resolved.rateCard);
    expect(forB.guideline).toBe(resolved.guideline);
    const forA = await service.bundleFor("2026-12-21", INSURER_A);
    expect(forA.insurerOverride).toBe(resolved.insurerOverrides[INSURER_A]);
    expect(forA).not.toHaveProperty("insurerRounding");
    expect(await service.bundleFor("2026-12-21")).not.toHaveProperty("insurerOverride");
    expect(tariffBundleOf(resolved, "0190a6b0-0000-7000-8000-0000000000ff")).not.toHaveProperty("insurerOverride");
    expect(tariffBundleOf(resolved, "__proto__")).not.toHaveProperty("insurerOverride");
  });

  it("keeps the entries immutable", async () => {
    const { db } = fakeDb([() => published("tag-a")]);
    const { service } = createBundleService({ db, cache: { now: () => 0 } });
    const resolved = await service.getBundle("2026-12-21");
    expect(Object.isFrozen(resolved)).toBe(true);
    expect(Object.isFrozen(resolved.insurerOverrides)).toBe(true);
  });
});

describe("override pairing", () => {
  const row = (id: string, insurerId: string, guidelineId: string) =>
    ({ id, code: id, status: "published", insurer_id: insurerId, guideline_id: guidelineId }) as Header;

  it("skips an override tied to a superseded guideline", () => {
    const rows = [row("old", INSURER_A, "guide-2022"), row("new", INSURER_B, "guide-2026")];
    expect(supersededOverrides(rows, "guide-2026").map(r => r.id)).toEqual(["old"]);
    expect(supersededOverrides(rows, "guide-2022").map(r => r.id)).toEqual(["new"]);
  });
});

describe("GET /tariff/bundle", () => {
  const config = { http: { host: "127.0.0.1", port: 3000, publicOrigin: "https://calc.example.test" } } as unknown as Config;
  const principal = { userId: "0190a6b0-0000-7000-8000-000000000001", roles: ["agent"], sessionId: "s", authLevel: 2 } as Principal;
  let app: App;
  let withTransaction: ReturnType<typeof fakeDb>["withTransaction"];

  beforeAll(async () => {
    // Per request: the module check (answered by the fake), then the cache, which loads once.
    const fake = fakeDb([() => undefined, () => published("W/\"tag-a\""), () => undefined, () => undefined, () => undefined]);
    withTransaction = fake.withTransaction;
    const bundle = createBundle({ db: fake.db, cache: { now: () => 0 } });
    app = await createApp({ config, csrf: { verify: async () => "valid" },
      guards: { access: createAccessGuard(async request => request.headers["x-test-user"] === "yes" ? principal : null),
        stepUp: () => async () => undefined } });
    app.register(API_PREFIX, bundle.routes);
    await app.server.ready();
  });

  afterAll(async () => {
    await app.server.close();
  });

  const get = (headers: Record<string, string> = {}, query = "?on=2026-12-21") => app.server.inject({
    method: "GET", url: `${API_PREFIX}/tariff/bundle${query}`, headers: { host: "calc.example.test", "x-test-user": "yes", ...headers },
  });

  it("answers the document with its ETag and private, no-cache; If-None-Match answers 304 without a body", async () => {
    const first = await get();
    expect(first.statusCode, first.body).toBe(200);
    expect(first.headers["etag"]).toBe("W/\"tag-a\"");
    expect(first.headers["cache-control"]).toBe("private, no-cache");
    const body = first.json<Record<string, unknown>>();
    expect(Object.keys(body).sort()).toEqual(["guideline", "insurer_overrides", "insurer_rounding", "ncb_transfer_enabled", "on",
      "rate_card", "rate_card_rounding"]);
    expect(Object.keys(body["insurer_overrides"] as object).sort()).toEqual([INSURER_A, INSURER_B]);
    const again = await get({ "if-none-match": "W/\"tag-a\"" });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe("");
    const changed = await get({ "if-none-match": "W/\"tag-old\"" });
    expect(changed.statusCode).toBe(200);
    // Three module checks and one build.
    expect(withTransaction).toHaveBeenCalledTimes(4);
  });

  it("refuses a malformed date and an anonymous caller", async () => {
    expect((await get({}, "?on=2024-02-30")).statusCode).toBe(422);
    expect((await get({ "x-test-user": "no" })).statusCode).toBe(401);
  });
});

describe("as-of resolution against the seeded database", () => {
  function asRole(role: string): string {
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
    return url.toString();
  }

  let db: Database;
  let calls = 0;
  let bundle: ReturnType<typeof createBundle>;

  beforeAll(() => {
    const config = loadConfig({
      NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
      DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "2",
      CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
      STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/nonexistent", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
    });
    db = createDb(config);
    const counting: Database = {
      withTransaction: (actor, fn) => { calls += 1; return db.withTransaction(actor, fn); },
      withReadonly: fn => db.withReadonly(fn),
      close: () => db.close(),
    };
    const quiet: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined, child: () => quiet };
    bundle = createBundle({ db: counting, log: quiet });
  });

  afterAll(async () => {
    await db.close();
  });

  it("resolves the right rate card on 2023-06-01, 2024-06-01 and today", async () => {
    expect((await bundle.getBundle("2023-06-01")).rateCard.rateCardCode).toBe("RC-2022-23");
    expect((await bundle.getBundle("2024-06-01")).rateCard.rateCardCode).toBe("RC-2024-01");
    const now = await bundle.getBundle();
    expect(now.on).toBe(today());
    expect(now.rateCard.validFrom <= today()).toBe(true);
    expect(now.rateCard.validTo === undefined || today() < now.rateCard.validTo).toBe(true);
  });

  it("resolves the right guideline on 2026-12-14 and 2026-12-15", async () => {
    expect((await bundle.getBundle("2026-12-14")).guideline.guidelineCode).toBe("IRDAI-BASE-2022");
    expect((await bundle.getBundle("2026-12-15")).guideline.guidelineCode).toBe("IRDAI-2026-4LAYER");
  });

  it("answers no_active_rate_card (503) before 2022-06-01", async () => {
    await expect(bundle.getBundle("2022-05-31")).rejects.toMatchObject({ code: "no_active_rate_card", status: 503 });
  });

  it("does not hit the database on the second call", async () => {
    const first = await bundle.getBundle("2025-01-15");
    const before = calls;
    const second = await bundle.getBundle("2025-01-15");
    expect(second).toBe(first);
    expect(calls).toBe(before);
    expect(await bundle.bundleEtag("2025-01-15")).toBe(first.etag);
  });

  it("only includes overrides that reference the guideline in force, keyed by insurer", async () => {
    const on = await bundle.getBundle("2026-12-15");
    for (const [insurerId, card] of Object.entries(on.insurerOverrides)) {
      expect(card.insurerId).toBe(insurerId);
      expect(card.guidelineCode).toBe(on.guideline.guidelineCode);
    }
  });
});
