/**
 * TAR-02 guidelines (specs/17 "## TAR-02" tests). The review rules and the resolution order run on in-memory
 * CC-04 documents; the as-of read, the seeded disclosure layouts and the publish refusals run against the
 * migrated and seeded dev database. Every database test that writes runs in one transaction that is rolled
 * back at the end, so the seeded guideline timeline is never changed.
 */
import { randomInt } from "node:crypto";
import { findOverrideRule, parseGuideline, resolveDisclosureSection } from "@calc-v2/calc-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUsers } from "../../iam/users/index.js";
import { createAccessGuard } from "../../platform/authz/index.js";
import type { Principal, RoleName } from "../../platform/authz/index.js";
import { loadConfig } from "../../platform/config/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Actor, Database, Db } from "../../platform/db/index.js";
import type { DomainEvent, Events } from "../../platform/events/index.js";
import { createApp, problem } from "../../platform/http/index.js";
import type { App } from "../../platform/http/index.js";
import {
  createGuidelineDraft, createGuidelines, findPublishedGuidelineOn, getGuideline, guidelineRoutes, loadGuideline,
  putGuidelineRules, validateGuideline,
} from "./index.js";
import type { GuidelineRules } from "./index.js";
import { reviewGuideline } from "./service.js";

// ---------------------------------------------------------------- in-memory documents

const DEFAULT_ROW = {
  vehicleClass: "*", premiumLineCode: "*", sectionCode: "od", sectionLabel: "A. Own Damage", sortOrder: 1,
  isMandatory: false, isOptionFormRequired: false,
};
const TP_ROW = { ...DEFAULT_ROW, premiumLineCode: "basic_third_party", sectionCode: "tp", sectionLabel: "B. Liability", sortOrder: 2, isMandatory: true };
const LOCKED = [
  { vehicleClass: "*", targetKind: "third_party_amount", targetKey: "*", mutability: "locked" },
  { vehicleClass: "*", targetKind: "tax_rule", targetKey: "*", mutability: "locked" },
];

function guide(overrideRules: object[], disclosureRules: object[] = [DEFAULT_ROW, TP_ROW]) {
  return parseGuideline({ guidelineCode: "TEST-GUIDE", validFrom: "2027-01-01", checksum: "draft", overrideRules, disclosureRules });
}
const errors = (g: ReturnType<typeof guide>) => reviewGuideline(g).findings.filter(f => f.severity === "error").map(f => f.rule);
const warnings = (g: ReturnType<typeof guide>) => reviewGuideline(g).findings.filter(f => f.severity === "warning").map(f => f.rule);

describe("validation (behaviour 3)", () => {
  it("passes the locked statutory set with a default disclosure row", () => {
    const report = reviewGuideline(guide([...LOCKED,
      { vehicleClass: "*", targetKind: "own_damage_rate", targetKey: "*", mutability: "bounded", min: "0.000", max: "100.000" }]));
    expect(report.ok).toBe(true);
    expect(report.findings).toEqual([]);
  });

  it("fails a bounded rule without bounds", () => {
    const g = guide([...LOCKED, { vehicleClass: "*", targetKind: "od_discount_percent", targetKey: "*", mutability: "bounded" }]);
    expect(reviewGuideline(g).ok).toBe(false);
    expect(errors(g)).toContain("bounded_has_bound");
  });

  it("fails a bounded rule whose min is above its max", () => {
    const g = guide([...LOCKED, { vehicleClass: "*", targetKind: "od_discount_percent", targetKey: "*", mutability: "bounded", min: "50.000", max: "10.000" }]);
    expect(errors(g)).toContain("bounded_has_bound");
  });

  it("fails an unlocked third_party_amount rule", () => {
    const g = guide([{ vehicleClass: "*", targetKind: "third_party_amount", targetKey: "*", mutability: "overridable" }, LOCKED[1] as object]);
    expect(reviewGuideline(g).ok).toBe(false);
    expect(errors(g)).toContain("statutory_locked");
  });

  it("fails a bounded tax_rule rule", () => {
    const g = guide([LOCKED[0] as object, { vehicleClass: "*", targetKind: "tax_rule", targetKey: "*", mutability: "bounded", min: "0.000", max: "18.000" }]);
    expect(errors(g)).toContain("statutory_locked");
  });

  it("fails a guideline with no default disclosure row", () => {
    const g = guide(LOCKED, [{ ...DEFAULT_ROW, vehicleClass: "private-car" }, TP_ROW]);
    expect(reviewGuideline(g).ok).toBe(false);
    expect(errors(g)).toContain("disclosure_default");
  });

  it("fails an unknown capability", () => {
    const g = guide([...LOCKED, { vehicleClass: "*", targetKind: "capability", targetKey: "no_such_capability", mutability: "locked" }]);
    expect(errors(g)).toContain("capability_known");
  });

  it("warns, without failing, on a class row identical to the '*' row", () => {
    const g = guide([...LOCKED, { vehicleClass: "private-car", targetKind: "tax_rule", targetKey: "*", mutability: "locked" }],
      [DEFAULT_ROW, TP_ROW, { ...TP_ROW, vehicleClass: "two-wheeler" }]);
    expect(reviewGuideline(g).ok).toBe(true);
    expect(warnings(g)).toEqual(["same_as_default", "same_as_default"]);
  });
});

describe("resolution order (behaviour 4)", () => {
  const g = guide([
    ...LOCKED,
    { vehicleClass: "private-car", targetKind: "parameter", targetKey: "imt23_percent", mutability: "overridable" },
    { vehicleClass: "private-car", targetKind: "parameter", targetKey: "*", mutability: "bounded", min: "0.000", max: "10.000" },
    { vehicleClass: "*", targetKind: "parameter", targetKey: "imt23_percent", mutability: "locked" },
    { vehicleClass: "*", targetKind: "parameter", targetKey: "*", mutability: "bounded", min: "0.000", max: "50.000" },
  ], [
    DEFAULT_ROW,
    { ...DEFAULT_ROW, vehicleClass: "private-car", premiumLineCode: "cpa", sectionCode: "section_3_pa", sectionLabel: "Section III", sortOrder: 3 },
    { ...DEFAULT_ROW, vehicleClass: "private-car", sectionCode: "section_4_od", sectionLabel: "Section IV", sortOrder: 4 },
    { ...DEFAULT_ROW, premiumLineCode: "cpa", sectionCode: "tp", sectionLabel: "B. Liability", sortOrder: 2 },
  ]);

  it("picks the most specific override rule: (class, key), (class, '*'), ('*', key), ('*', '*')", () => {
    expect(findOverrideRule(g, "private-car", "parameter", "imt23_percent").mutability).toBe("overridable");
    expect(findOverrideRule(g, "private-car", "parameter", "accessories_percent")).toMatchObject({ vehicleClass: "private-car", targetKey: "*", mutability: "bounded" });
    expect(findOverrideRule(g, "two-wheeler", "parameter", "imt23_percent")).toMatchObject({ vehicleClass: "*", targetKey: "imt23_percent", mutability: "locked" });
    expect(findOverrideRule(g, "two-wheeler", "parameter", "accessories_percent")).toMatchObject({ vehicleClass: "*", targetKey: "*", mutability: "bounded" });
  });

  it("picks the most specific disclosure rule in the same order", () => {
    expect(resolveDisclosureSection(g, "private-car", "cpa").sectionCode).toBe("section_3_pa");
    expect(resolveDisclosureSection(g, "private-car", "basic_od").sectionCode).toBe("section_4_od");
    expect(resolveDisclosureSection(g, "two-wheeler", "cpa").sectionCode).toBe("tp");
    expect(resolveDisclosureSection(g, "two-wheeler", "basic_od").sectionCode).toBe("od");
  });
});

// ---------------------------------------------------------------- database

const published: DomainEvent[] = [];
const principals = new Map<string, Principal>();
let db: Database;
let app: App;
let maker: Principal;
let checker: Principal;
let stepUpFresh = false;

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}
const staff = (p: Principal): Actor => ({ kind: "staff", userId: p.userId });

/** Runs `fn` in one staff transaction and rolls it back, whatever `fn` wrote. */
async function rolledBack(as: Principal, fn: (tx: Db) => Promise<void>): Promise<void> {
  const ROLLBACK = "TAR-02 test rollback";
  await expect(db.withTransaction(staff(as), async tx => {
    await fn(tx);
    throw new Error(ROLLBACK);
  })).rejects.toThrow(ROLLBACK);
}
const codeOf = async (work: Promise<unknown>) => work.then(() => "resolved", (error: { code?: string }) => error.code);

async function person(roles: RoleName[]): Promise<Principal> {
  const users = createUsers();
  const user = await db.withTransaction({ kind: "system" }, trx =>
    users.createUser(trx, { fullName: "Tariff tester", status: "active", roles, mobile: `9${String(randomInt(1e8, 1e9))}` }));
  const principal = { userId: user.userId, roles, sessionId: "test", authLevel: 2 } as Principal;
  principals.set(user.userId, principal);
  return principal;
}

const VALID_RULES: GuidelineRules = {
  override: [
    { vehicleClassCode: "*", targetKind: "third_party_amount", targetKey: "*", mutability: "locked", minValue: null, maxValue: null, ruleNote: null },
    { vehicleClassCode: "*", targetKind: "tax_rule", targetKey: "*", mutability: "locked", minValue: null, maxValue: null, ruleNote: null },
    { vehicleClassCode: "*", targetKind: "od_discount_percent", targetKey: "*", mutability: "bounded", minValue: "0.000", maxValue: "90.000", ruleNote: null },
  ],
  disclosure: [
    { vehicleClassCode: "*", premiumLineCode: "*", disclosureSectionCode: "od", disclosureSectionLabel: "A. Own Damage", sortOrder: 1, isMandatory: false, isOptionFormRequired: false },
    { vehicleClassCode: "*", premiumLineCode: "basic_third_party", disclosureSectionCode: "tp", disclosureSectionLabel: "B. Liability", sortOrder: 2, isMandatory: true, isOptionFormRequired: false },
  ],
};
const guideCode = () => `TEST-TAR02-${String(randomInt(1e8, 1e9))}`;

beforeAll(async () => {
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp/calc-v2-guideline-tests", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  const events = { publish: async (_trx: unknown, event: DomainEvent) => { published.push(event); return "event"; }, subscribe: () => undefined } as unknown as Events;
  app = await createApp({
    config, csrf: { verify: async () => "valid" },
    guards: {
      access: createAccessGuard(async request => principals.get(String(request.headers["x-test-user"])) ?? null),
      stepUp: action => async () => {
        if (!stepUpFresh) throw problem("step_up_required", { status: 403, extensions: { action } });
      },
    },
  });
  app.register("/api/v1", guidelineRoutes({ db, events }));
  await app.server.ready();
  maker = await person(["tariff_admin"]);
  checker = await person(["tariff_admin"]);
});
afterAll(async () => {
  await app?.server.close();
  await db?.close();
});

describe("as-of read of the seeded guidelines (behaviour 5, 7)", () => {
  it("returns IRDAI-BASE-2022 on 2026-12-14 and IRDAI-2026-4LAYER on 2026-12-15", async () => {
    const [before, after] = await db.withTransaction({ kind: "system" }, async tx =>
      [await findPublishedGuidelineOn(tx, "2026-12-14"), await findPublishedGuidelineOn(tx, "2026-12-15")]);
    expect(before).toMatchObject({ code: "IRDAI-BASE-2022", status: "published", valid_from: "2022-06-01", valid_to: "2026-12-15" });
    expect(after).toMatchObject({ code: "IRDAI-2026-4LAYER", status: "published", valid_from: "2026-12-15" });
    expect(after?.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it("has no guideline before 2022-06-01", async () => {
    expect(await db.withTransaction({ kind: "system" }, tx => findPublishedGuidelineOn(tx, "2022-05-31"))).toBeNull();
  });

  it("in the 2026 guideline resolves pcv-three-wheeler to od/tp and private-car to Sections I–IV", async () => {
    const g = await db.withTransaction({ kind: "system" }, async tx => {
      const header = await findPublishedGuidelineOn(tx, "2026-12-15");
      return loadGuideline(tx, header?.id ?? "");
    });
    expect(g.guidelineCode).toBe("IRDAI-2026-4LAYER");
    const section = (cls: "pcv-three-wheeler" | "private-car" | "two-wheeler", line: string) => resolveDisclosureSection(g, cls, line).sectionCode;
    expect(section("pcv-three-wheeler", "basic_od")).toBe("od");
    expect(section("pcv-three-wheeler", "basic_third_party")).toBe("tp");
    expect(section("pcv-three-wheeler", "passenger_cover")).toBe("tp");
    expect(section("pcv-three-wheeler", "cpa")).toBe("tp");
    expect(section("private-car", "basic_third_party")).toBe("section_1_tp");
    expect(section("private-car", "legal_liability_employees")).toBe("section_2_occupant_ll");
    expect(section("private-car", "cpa")).toBe("section_3_pa");
    expect(section("private-car", "basic_od")).toBe("section_4_od");
    expect(section("two-wheeler", "basic_third_party")).toBe("section_1_tp");
    const occupant = resolveDisclosureSection(g, "private-car", "passenger_cover");
    expect(occupant).toMatchObject({ isMandatory: false, isOptionFormRequired: true });
    expect(resolveDisclosureSection(g, "private-car", "basic_third_party")).toMatchObject({ isMandatory: true, isOptionFormRequired: false });
  });

  it("seeds the locked set in both guidelines (behaviour 6)", async () => {
    const guides = await db.withTransaction({ kind: "system" }, async tx => Promise.all(["2026-12-14", "2026-12-15"].map(async on =>
      loadGuideline(tx, (await findPublishedGuidelineOn(tx, on))?.id ?? ""))));
    for (const g of guides) {
      expect(findOverrideRule(g, "private-car", "third_party_amount", "basic").mutability).toBe("locked");
      expect(findOverrideRule(g, "two-wheeler", "tax_rule", "basic_od").mutability).toBe("locked");
      expect(reviewGuideline(g).ok).toBe(true);
    }
  });
});

describe("lifecycle (behaviour 1, 2, 7)", () => {
  const guidelines = () => createGuidelines({ events: { publish: async (_trx: unknown, event: DomainEvent) => { published.push(event); return "event"; }, subscribe: () => undefined } as unknown as Events });

  it("keeps a draft whose rules fail validation", async () => {
    await rolledBack(checker, async tx => {
      const draft = await createGuidelineDraft(tx, { guidelineCode: guideCode() }, maker);
      await putGuidelineRules(tx, draft.id, { ...VALID_RULES, override: VALID_RULES.override.map(r =>
        r.targetKind === "third_party_amount" ? { ...r, mutability: "overridable" as const } : r) }, maker);
      expect(await codeOf(validateGuideline(tx, draft.id, maker))).toBe("validation_failed");
      expect((await getGuideline(tx, draft.id)).status).toBe("draft");
    });
  });

  it("replaces both rule tables of a draft, then freezes them once validated", async () => {
    await rolledBack(checker, async tx => {
      const draft = await createGuidelineDraft(tx, { guidelineCode: guideCode(), sourceReference: "test" }, maker);
      expect(draft).toMatchObject({ status: "draft", created_by_user_id: maker.userId });
      await putGuidelineRules(tx, draft.id, { override: VALID_RULES.override.slice(0, 1), disclosure: VALID_RULES.disclosure.slice(0, 1) }, maker);
      await putGuidelineRules(tx, draft.id, VALID_RULES, maker);
      const stored = await getGuideline(tx, draft.id);
      expect(stored.content.override).toHaveLength(3);
      expect(stored.content.disclosure).toHaveLength(2);
      const report = await validateGuideline(tx, draft.id, maker);
      expect(report.errors).toEqual([]);
      expect(report.checksum).toMatch(/^[0-9a-f]{64}$/);
      expect(await getGuideline(tx, draft.id)).toMatchObject({ status: "validated", checksum: report.checksum });
      expect(await codeOf(putGuidelineRules(tx, draft.id, VALID_RULES, maker))).toBe("card_not_draft");
    });
  });

  it("refuses a publish by the creator", async () => {
    await rolledBack(maker, async tx => {
      const service = guidelines();
      const draft = await service.createGuidelineDraft(tx, { guidelineCode: guideCode() }, maker);
      await service.putGuidelineRules(tx, draft.id, VALID_RULES, maker);
      await service.validateGuideline(tx, draft.id, maker);
      expect(await codeOf(service.publishGuideline(tx, draft.id, "2027-06-01", maker))).toBe("maker_checker_violation");
    });
  });

  it("refuses to publish a draft", async () => {
    await rolledBack(checker, async tx => {
      const service = guidelines();
      const draft = await service.createGuidelineDraft(tx, { guidelineCode: guideCode() }, maker);
      expect(await codeOf(service.publishGuideline(tx, draft.id, "2027-06-01", checker))).toBe("card_not_validated");
    });
  });

  it("publishes by a checker, closes the open guideline at valid_from and announces it", async () => {
    published.length = 0;
    await rolledBack(checker, async tx => {
      const service = guidelines();
      const code = guideCode();
      const draft = await service.createGuidelineDraft(tx, { guidelineCode: code }, maker);
      await service.putGuidelineRules(tx, draft.id, VALID_RULES, maker);
      const { checksum } = await service.validateGuideline(tx, draft.id, maker);
      const header = await service.publishGuideline(tx, draft.id, "2027-06-01", checker);
      expect(header).toMatchObject({ status: "published", valid_from: "2027-06-01", approved_by_user_id: checker.userId, checksum });
      expect(await service.findPublishedGuidelineOn(tx, "2027-05-31")).toMatchObject({ code: "IRDAI-2026-4LAYER", valid_to: "2027-06-01" });
      expect(await service.findPublishedGuidelineOn(tx, "2027-06-01")).toMatchObject({ id: draft.id });
      expect(published).toEqual([{ name: "GuidelinePublished", guidelineId: draft.id, guidelineCode: code, validFrom: "2027-06-01", checksum }]);
    });
    // Rolled back: the seeded timeline is as before.
    expect(await db.withTransaction({ kind: "system" }, tx => findPublishedGuidelineOn(tx, "2027-06-01"))).toMatchObject({ code: "IRDAI-2026-4LAYER" });
  });
});

describe("publish route", () => {
  const publish = (id: string) => app.server.inject({
    method: "POST", url: `/api/v1/tariff/guidelines/${id}/publish`, payload: { valid_from: "2027-06-01" },
    headers: { host: "localhost:3000", "x-test-user": checker.userId },
  });

  it("refuses a publish without a fresh step-up, before anything else", async () => {
    const seeded = await db.withTransaction({ kind: "system" }, tx => findPublishedGuidelineOn(tx, "2026-12-15"));
    stepUpFresh = false;
    const refused = await publish(seeded?.id ?? "");
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ code: "step_up_required", action: "rate_card_publish" });
    // The same call with a fresh step-up reaches the service, which refuses a card that is already published.
    stepUpFresh = true;
    const reached = await publish(seeded?.id ?? "");
    expect(reached.statusCode).toBe(409);
    expect(reached.json()).toMatchObject({ code: "card_not_validated" });
    stepUpFresh = false;
  });
});
