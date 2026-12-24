/**
 * TAR-01 rate-cards (specs/17 "## TAR-01", LLD "Tests") against the migrated and seeded dev database. The service
 * runs in the real transaction, triggers and constraints; events are kept in memory. Every write of a card is made
 * in a transaction the test rolls back, so the seeded timeline of record (doc 09) is never changed: a published
 * card cannot be removed again. Two publishes that really race need both to commit, so that case runs in the
 * disposable database of `e2e/isolated.sh` (`e2e/tariff.mjs`); here the exclusion constraint is shown directly.
 * Only the two test users are committed (as the other suites of apps/api do).
 */
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUsers } from "../../iam/users/index.js";
import { wasAudited } from "../../platform/audit/index.js";
import { createAccessGuard, type Principal } from "../../platform/authz/index.js";
import { loadConfig } from "../../platform/config/index.js";
import { createDb, type Actor, type Database, type Db } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { createApp, problem, type App } from "../../platform/http/index.js";
import { todayIst } from "../card-lifecycle/index.js";
import { createRateCardService, rateCardRoutes, type CardContent, type RateCardService, type TabularFile } from "./index.js";

const published: { name: string; [key: string]: unknown }[] = [];
const events = {
  publish: async (_trx: unknown, event: { name: string }) => { published.push(event); return randomUUID(); },
  subscribe: () => undefined,
} as unknown as Events;

let db: Database;
let app: App;
let service: RateCardService;
let maker: Principal;
let checker: Principal;
let actor: Actor;
/** The open-ended card of the seeded timeline (RC-2025-09 on a fresh seed) and its content. */
let current: { id: string; code: string; from: string; content: CardContent };

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}

const ROLLBACK = new Error("rolled back by the test");

/** Runs `work` in one transaction and rolls it back; resolves to what `work` returned. */
async function rolledBack<T>(work: (tx: Db) => Promise<T>): Promise<T> {
  let result: { value: T } | undefined;
  await expect(db.withTransaction(actor, async (tx) => {
    result = { value: await work(tx) };
    throw ROLLBACK;
  })).rejects.toBe(ROLLBACK);
  if (result === undefined) throw new Error("work did not finish");
  return result.value;
}

/** A statement expected to fail, under a savepoint so the enclosing transaction goes on. */
async function refused(work: (savepoint: Db) => Promise<unknown>): Promise<unknown> {
  try {
    await db.withTransaction(actor, async (savepoint) => { await work(savepoint); });
  } catch (error) {
    return error;
  }
  throw new Error("expected the statement to be refused");
}

/** The content as an import file (one sheet, a `table` column, database column names). */
function csvOf(content: CardContent): TabularFile {
  const headers = new Set<string>(["table"]);
  const rows: Record<string, unknown>[] = [];
  for (const [table, records] of Object.entries(content) as [string, Record<string, unknown>[]][]) {
    for (const record of records) {
      for (const key of Object.keys(record)) headers.add(key);
      rows.push({ table, ...record });
    }
  }
  const cell = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const text = [[...headers].join(","), ...rows.map((row) => [...headers].map((key) => cell(row[key])).join(","))].join("\n");
  return { fileName: "rates.csv", bytes: new TextEncoder().encode(text) };
}

const code = () => `RC-T01-${randomUUID().slice(0, 8).toUpperCase()}`;

/** A draft of `current`'s content (or `content`) created by the maker. */
async function draftOf(tx: Db, content: CardContent = current.content, cardCode = code()) {
  const header = await service.createDraft(tx, { rate_card_code: cardCode }, maker);
  expect(header.status).toBe("draft");
  expect(header.createdByUserId).toBe(maker.userId);
  await service.importContent(tx, header.rateCardId, csvOf(content), maker);
  return header;
}

async function validated(tx: Db, content: CardContent = current.content) {
  const header = await draftOf(tx, content);
  const report = await service.validateCard(tx, header.rateCardId, maker);
  expect(report.errors).toEqual([]);
  expect(report.checksum).toMatch(/^[0-9a-f]{64}$/);
  return { ...header, checksum: report.checksum ?? "" };
}

/** A content with one own damage rate changed by 0.001. */
function withOneCellChanged(content: CardContent): CardContent {
  const [first, ...rest] = content.own_damage_rates;
  if (first === undefined) throw new Error("the seeded card has no own damage rates");
  const [whole = "0", fraction = ""] = first.rate_percent.split(".");
  const thousandths = BigInt(whole + fraction.padEnd(3, "0").slice(0, 3)) + (first.rate_percent === "100.000" ? -1n : 1n);
  const digits = thousandths.toString().padStart(4, "0");
  return { ...content, own_damage_rates: [{ ...first, rate_percent: `${digits.slice(0, -3)}.${digits.slice(-3)}` }, ...rest] };
}

/** A date at which a successor of `current` may start: after its start and after today. */
const SUCCESSOR_FROM = "2090-01-01";

beforeAll(async () => {
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp/calc-v2-tar01-tests", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  service = createRateCardService({ events });
  const users = createUsers();
  const person = async (name: string): Promise<Principal> => {
    const { userId } = await db.withTransaction({ kind: "system" }, (trx) =>
      users.createUser(trx, { fullName: name, status: "active", roles: ["tariff_admin"], mobile: `9${String(randomInt(1e8, 1e9))}` }));
    return { userId, roles: ["tariff_admin"], sessionId: randomUUID(), authLevel: 2 } as Principal;
  };
  maker = await person("Tariff maker");
  checker = await person("Tariff checker");
  actor = { kind: "staff", userId: maker.userId };

  const principals = new Map([[maker.userId, maker], [checker.userId, checker]]);
  app = await createApp({
    config, csrf: { verify: async () => "valid" },
    guards: {
      access: createAccessGuard(async (request) => principals.get(String(request.headers["x-test-user"])) ?? null),
      // IAM-09 stands in: the step-up window is open only when the test says so.
      stepUp: (action) => async (request) => {
        if (request.headers["x-test-step-up"] !== action) throw problem("step_up_required", { status: 403, extensions: { action } });
      },
    },
  });
  app.register("/api/v1", rateCardRoutes({ db, events, documents: { readUpload: async () => { throw problem("bad_request"); } } }));
  await app.server.ready();

  const open = await db.withTransaction(actor, async (tx) => {
    const header = await service.findPublishedOn(tx, todayIst());
    if (header === null || header.validDuring === null) throw new Error("the dev database has no rate card in force today");
    return { id: header.rateCardId, code: header.rateCardCode, from: header.validDuring.from,
      content: (await service.getCard(tx, header.rateCardId)).content };
  });
  current = open;
});

afterAll(async () => {
  await app?.server.close();
  await db?.close();
});

describe("frozen content", () => {
  it("refuses a content write on a validated card, in the service and in the trigger", async () => {
    await rolledBack(async (tx) => {
      const card = await validated(tx);
      expect((await service.getCard(tx, card.rateCardId)).status).toBe("validated");
      await expect(service.importContent(tx, card.rateCardId, csvOf(current.content), maker))
        .rejects.toMatchObject({ code: "card_not_draft", status: 409 });
      const band = current.content.bands[0];
      if (band === undefined) throw new Error("the seeded card has no bands");
      // tariff.assert_rate_card_draft(): restrict_violation on insert, update and delete.
      const insert = await refused((t) => sql`insert into tariff.bands (rate_card_id, vehicle_class_code, band_kind, band_code, lower_bound, upper_bound)
        values (${card.rateCardId}::uuid, ${band.vehicle_class_code}, ${band.band_kind}, ${"T01-" + band.band_code}, 0, null)`.execute(t));
      expect(insert).toMatchObject({ code: "23001" });
      const update = await refused((t) => sql`update tariff.own_damage_rates set rate_percent = rate_percent where rate_card_id = ${card.rateCardId}::uuid`.execute(t));
      expect(update).toMatchObject({ code: "23001" });
      const remove = await refused((t) => sql`delete from tariff.tax_rules where rate_card_id = ${card.rateCardId}::uuid`.execute(t));
      expect(remove).toMatchObject({ code: "23001" });
    });
  });

  it("refuses a content write on a published card", async () => {
    await rolledBack(async (tx) => {
      await expect(service.importContent(tx, current.id, csvOf(current.content), maker))
        .rejects.toMatchObject({ code: "card_not_draft", status: 409 });
      const remove = await refused((t) => sql`delete from tariff.parameters where rate_card_id = ${current.id}::uuid`.execute(t));
      expect(remove).toMatchObject({ code: "23001" });
    });
  });
});

describe("import", () => {
  it("writes nothing when a cell is not a number", async () => {
    await rolledBack(async (tx) => {
      const card = await draftOf(tx);
      const before = (await service.getCard(tx, card.rateCardId)).content;
      const bad = { ...current.content, parameters: current.content.parameters.map((p, i) => (i === 0 ? { ...p, parameter_value: "twelve" } : p)) };
      await expect(service.importContent(tx, card.rateCardId, csvOf(bad), maker)).rejects.toMatchObject({ code: "validation_failed", status: 422 });
      expect((await service.getCard(tx, card.rateCardId)).content).toEqual(before);
    });
  });

  it("replaces the whole content: the draft reads back exactly the imported rows", async () => {
    await rolledBack(async (tx) => {
      const card = await draftOf(tx);
      const rows = Object.values(current.content).reduce((n, table: unknown[]) => n + table.length, 0);
      expect(await service.importContent(tx, card.rateCardId, csvOf(current.content), maker)).toEqual({ rows });
      expect((await service.getCard(tx, card.rateCardId)).content).toEqual(current.content);
    });
  });
});

describe("checksum", () => {
  it("is the same after a re-import and changes when one cell changes", async () => {
    const cardCode = code();
    const once = await rolledBack(async (tx) => {
      const card = await draftOf(tx, current.content, cardCode);
      return (await service.validateCard(tx, card.rateCardId, maker)).checksum;
    });
    const twice = await rolledBack(async (tx) => {
      const card = await draftOf(tx, current.content, cardCode);
      await service.importContent(tx, card.rateCardId, csvOf(current.content), maker);
      return (await service.validateCard(tx, card.rateCardId, maker)).checksum;
    });
    const changed = await rolledBack(async (tx) => {
      const card = await draftOf(tx, withOneCellChanged(current.content), cardCode);
      return (await service.validateCard(tx, card.rateCardId, maker)).checksum;
    });
    expect(once).toMatch(/^[0-9a-f]{64}$/);
    expect(twice).toBe(once);
    expect(changed).toMatch(/^[0-9a-f]{64}$/);
    expect(changed).not.toBe(once);
  });

  it("is stored at validation and the card leaves draft", async () => {
    await rolledBack(async (tx) => {
      const card = await validated(tx);
      const header = await service.getCard(tx, card.rateCardId);
      expect(header.status).toBe("validated");
      expect(header.checksum).toBe(card.checksum);
      expect(header.validDuring).toBeNull();
    });
  });
});

describe("validate", () => {
  it("keeps a card with an incomplete own damage grid in draft and returns the errors", async () => {
    await rolledBack(async (tx) => {
      const incomplete = { ...current.content, own_damage_rates: current.content.own_damage_rates.slice(1) };
      const card = await draftOf(tx, incomplete);
      const report = await service.validateCard(tx, card.rateCardId, maker);
      expect(report.errors.length).toBeGreaterThan(0);
      expect(report.errors.every((f) => f.severity === "error")).toBe(true);
      expect(report.checksum).toBeUndefined();
      const header = await service.getCard(tx, card.rateCardId);
      expect(header.status).toBe("draft");
      expect(header.checksum).toBeNull();
    });
  });

  it("validates a draft only", async () => {
    await rolledBack(async (tx) => {
      const card = await validated(tx);
      await expect(service.validateCard(tx, card.rateCardId, maker)).rejects.toMatchObject({ code: "card_not_draft", status: 409 });
    });
  });
});

describe("diff", () => {
  it("names the one changed cell with its percentage change, in any status", async () => {
    await rolledBack(async (tx) => {
      const card = await draftOf(tx, withOneCellChanged(current.content));
      const diff = await service.diffCards(tx, card.rateCardId, current.id);
      expect(diff.added).toEqual([]);
      expect(diff.removed).toEqual([]);
      expect(diff.changed).toHaveLength(1);
      expect(diff.changed[0]).toMatchObject({ table: "own_damage_rates" });
      expect(diff.changed[0]?.change_percent).toMatch(/^-?\d+\.\d{3}$/);
      const same = await service.diffCards(tx, current.id, current.id);
      expect([...same.added, ...same.removed, ...same.changed]).toEqual([]);
    });
  });
});

describe("publish", () => {
  it("refuses a card that is not validated", async () => {
    await rolledBack(async (tx) => {
      const card = await draftOf(tx);
      await expect(service.publishCard(tx, card.rateCardId, SUCCESSOR_FROM, checker)).rejects.toMatchObject({ code: "card_not_validated", status: 409 });
    });
  });

  it("refuses the creator of the card (maker ≠ checker)", async () => {
    await rolledBack(async (tx) => {
      const card = await validated(tx);
      await expect(service.publishCard(tx, card.rateCardId, SUCCESSOR_FROM, maker))
        .rejects.toMatchObject({ code: "maker_checker_violation", status: 403 });
      expect((await service.getCard(tx, card.rateCardId)).status).toBe("validated");
    });
  });

  it("is 403 step_up_required without a fresh step-up", async () => {
    const id = randomUUID();
    const call = (headers: Record<string, string>) => app.server.inject({
      method: "POST", url: `/api/v1/rate-cards/${id}/publish`, payload: { valid_from: SUCCESSOR_FROM },
      headers: { host: "localhost:3000", "x-test-user": checker.userId, ...headers },
    });
    const without = await call({});
    expect(without.statusCode).toBe(403);
    expect(without.json()).toMatchObject({ code: "step_up_required" });
    // With the step-up the same request reaches the service (an unknown card is not found).
    const withStepUp = await call({ "x-test-step-up": "rate_card_publish" });
    expect(withStepUp.statusCode).toBe(404);
  });

  it("closes the predecessor at the same date: no gap, no overlap", async () => {
    published.length = 0;
    await rolledBack(async (tx) => {
      const card = await validated(tx);
      const header = await service.publishCard(tx, card.rateCardId, SUCCESSOR_FROM, checker);
      expect(header).toMatchObject({ status: "published", checksum: card.checksum, approvedByUserId: checker.userId,
        createdByUserId: maker.userId, validDuring: { from: SUCCESSOR_FROM, to: null } });
      const predecessor = await service.getCard(tx, current.id);
      expect(predecessor.validDuring).toEqual({ from: current.from, to: SUCCESSOR_FROM });
      expect((await service.findPublishedOn(tx, "2089-12-31"))?.rateCardId).toBe(current.id);
      expect((await service.findPublishedOn(tx, SUCCESSOR_FROM))?.rateCardId).toBe(card.rateCardId);

      const timeline = (await service.listCards(tx, { status: "published" }))
        .map((c) => c.validDuring)
        .filter((v): v is { from: string; to: string | null } => v !== null)
        .sort((a, b) => (a.from < b.from ? -1 : 1));
      for (let i = 1; i < timeline.length; i++) expect(timeline[i - 1]?.to).toBe(timeline[i]?.from);
      expect(timeline.at(-1)).toEqual({ from: SUCCESSOR_FROM, to: null });

      expect(published).toEqual([{ name: "RateCardPublished", rateCardId: card.rateCardId, rateCardCode: card.rateCardCode,
        validFrom: SUCCESSOR_FROM, checksum: card.checksum }]);
      expect(await wasAudited(tx, "rate_card_published", "rate_card", card.rateCardId)).toBe(true);
    });
  });

  it("refuses a start that is not later than the start of the card it would close", async () => {
    await rolledBack(async (tx) => {
      const card = await validated(tx);
      await expect(service.publishCard(tx, card.rateCardId, current.from, checker)).rejects.toMatchObject({ code: "validity_overlap", status: 409 });
    });
  });

  it("refuses a second card over the same dates: the service, and the exclusion constraint behind it", async () => {
    await rolledBack(async (tx) => {
      const first = await validated(tx);
      const second = await validated(tx);
      await service.publishCard(tx, first.rateCardId, SUCCESSOR_FROM, checker);
      await expect(service.publishCard(tx, second.rateCardId, SUCCESSOR_FROM, checker)).rejects.toMatchObject({ code: "validity_overlap", status: 409 });
      // A writer that skipped the service check still cannot overlap: ex_cards_published_no_overlap.
      const overlap = await refused((t) => sql`update tariff.cards set status = 'published', valid_during = daterange(${SUCCESSOR_FROM}::date, null),
        approved_by_user_id = ${checker.userId}::uuid where rate_card_id = ${second.rateCardId}::uuid`.execute(t));
      const name = (overlap as { constraintName?: string; constraint?: string });
      expect(name.constraintName ?? name.constraint).toBe("ex_cards_published_no_overlap");
    });
  });

  it("checks the checksum again at publication", async () => {
    await rolledBack(async (tx) => {
      const card = await validated(tx);
      // The trigger lets a validated card return to draft (checksum cleared); a changed checksum cannot be stored
      // while validated, so the mismatch is made by returning to draft, editing and validating under a forged sum.
      await sql`update tariff.cards set status = 'draft', checksum = null where rate_card_id = ${card.rateCardId}::uuid`.execute(tx);
      await service.importContent(tx, card.rateCardId, csvOf(withOneCellChanged(current.content)), maker);
      await sql`update tariff.cards set status = 'validated', checksum = ${card.checksum} where rate_card_id = ${card.rateCardId}::uuid`.execute(tx);
      await expect(service.publishCard(tx, card.rateCardId, SUCCESSOR_FROM, checker)).rejects.toMatchObject({ code: "checksum_mismatch", status: 409 });
    });
  });
});

describe("findPublishedOn", () => {
  it("returns the three seeded cards of the timeline of record and nothing before 2022-06-01", async () => {
    const on = (date: string) => db.withTransaction(actor, (tx) => service.findPublishedOn(tx, date));
    expect((await on("2023-06-01"))?.rateCardCode).toBe("RC-2022-23");
    expect((await on("2024-06-01"))?.rateCardCode).toBe("RC-2024-01");
    expect((await on(todayIst()))?.rateCardCode).toBe("RC-2025-09");
    expect(await on("2022-05-31")).toBeNull();
    expect((await on("2022-06-01"))?.validDuring).toEqual({ from: "2022-06-01", to: "2024-01-05" });
    expect((await on("2024-01-05"))?.validDuring).toEqual({ from: "2024-01-05", to: "2025-09-22" });
    expect((await on("2025-09-22"))?.validDuring).toEqual({ from: "2025-09-22", to: null });
  });

  it("loads the card in force as the CC-03 document", async () => {
    const card = await db.withTransaction(actor, (tx) => service.loadCard(tx, current.id));
    expect(card.rateCardCode).toBe(current.code);
    expect(card.ownDamageRates).toHaveLength(current.content.own_damage_rates.length);
    expect(card.taxRules).toHaveLength(current.content.tax_rules.length);
  });
});
