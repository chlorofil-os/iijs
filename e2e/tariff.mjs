// Run with bash e2e/isolated.sh. Publish only in that disposable database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signIn } from "./fixture.mjs";
const maker = await signIn(31401);
const checker = await signIn(31402);
const member = await signIn(31403);

const cards = "/rate-cards";
const guides = "/tariff/guidelines";
const overrides = "/tariff/insurer-overrides";
const bundle = "/tariff/bundle?on=";
const date = "2030-01-01";
const quote = { vehicle_class: "private-car", policy_variant: "comprehensive",
  inputs: { vehicle_age: "new", zone: "A", fuel: "non-ev", cc_band: 1, insured_value: "500000" } };
const calculate = "/quotes/calculate";
const transfer = { ...quote, inputs: { ...quote.inputs, ncb_transfer: true, ncb_pct: 25 } };
const original = await maker("GET", cards + "/published?on=2026-12-22");
const current = await maker("GET", cards + "/" + original.id);
const older = await maker("GET", cards + "/published?on=2023-06-01");
assert.equal(older.code, "RC-2022-23");
assert.equal(original.code, "RC-2025-09");
await member("GET", cards, undefined, 403);
await member("POST", cards, { rate_card_code: "RC-MEMBER" }, 403);
await maker("GET", cards + "/published?on=2022-05-31", undefined, 503);

function csv(content) {
  const headers = new Set(["table"]);
  const rows = [];
  for (const [table, records] of Object.entries(content)) {
    for (const row of records) {
      for (const key of Object.keys(row)) headers.add(key);
      rows.push({ table, ...row });
    }
  }
  const cell = value => '"' + String(value ?? "").replaceAll('"', '""') + '"';
  return [[...headers].join(","), ...rows.map(r => [...headers].map(k => cell(r[k])).join(","))].join("\n");
}

function upload(text) {
  const form = new FormData();
  form.set("file", new Blob([text], { type: "text/csv" }), "rates.csv");
  return form;
}

const data = { rate_card_code: "RC-E2E", source_reference: "Anonymous integration fixture",
  rounding_policy: "WHOLE_RUPEE_HALF_UP", ncb_transfer_enabled: true };
const rate = await maker("POST", cards, data, 201);
const path = cards + "/" + rate.id;
assert.equal(rate.status, "draft");
await maker("POST", cards, data, 409);
await maker("POST", path + "/validate", {}, 422);
await maker("POST", path + "/publish", { valid_from: date }, 409);
const rows = csv(current.content);
const first = await maker("POST", path + "/import", upload(rows));
assert.ok(first.rows > 100);
await maker("POST", path + "/import", upload("table,vehicle_class,key,unit,value\nparameters,*,bad,count,not-a-number"), 422);
assert.deepEqual((await maker("GET", path)).content, current.content);
assert.deepEqual(await maker("POST", path + "/import", upload(rows)), first);
const diff = await maker("GET", path + "/diff?against=" + original.id);
assert.deepEqual(diff.changed.map(c => c.key).sort(), ["ncb_transfer_enabled", "rounding_policy"]);
assert.equal(diff.removed.length + diff.added.length, 0);
const report = await maker("POST", path + "/validate", {});
assert.match(report.checksum, /^[a-f0-9]{64}$/);
await maker("POST", path + "/import", upload(rows), 409);
const own = await maker("POST", path + "/publish", { valid_from: date }, 403);
assert.equal(own.code, "maker_checker_violation");
await checker("POST", path + "/publish", { valid_from: "2024-01-01" }, 409);
const published = await checker("POST", path + "/publish", { valid_from: date });
assert.equal(published.checksum, report.checksum);
assert.notEqual(published.approved_by_user_id, published.created_by_user_id);
assert.equal((await maker("GET", cards + "/" + original.id)).valid_to, date);
assert.equal((await member("GET", bundle + "2029-12-31")).ncb_transfer_enabled, false);
assert.equal((await member("GET", bundle + date)).ncb_transfer_enabled, true);
await member("POST", calculate, { ...transfer, as_of: "2029-12-31" }, 422);
const ncb = await member("POST", calculate, { ...transfer, as_of: date });
assert.equal(ncb.meta.rounding, "WHOLE_RUPEE_HALF_UP");
assert.ok(ncb.lines.some(l => l.code === "ncb" && l.amount.startsWith("-")));
// Rounding is read-only for customers, agents and partners: an explicit one is refused (403).
const explicitRounding = { ...transfer, as_of: date, rounding: "LINE_HALF_UP" };
const refused = await member("POST", calculate, explicitRounding, 403);
assert.deepEqual(Object.keys(refused.errors), ["rounding"]);
const refusedSave = await member("POST", "/quotes", { ...explicitRounding, source_workspace_id: randomUUID(),
  source_card_id: randomUUID(), client_request_id: randomUUID() }, 403);
assert.deepEqual(Object.keys(refusedSave.errors), ["rounding"]);
assert.equal((await maker("POST", calculate, explicitRounding)).meta.rounding, "LINE_HALF_UP");
console.log("Rate-card validation, import rollback, independent approval, effective dates and NCB passed");

const existing = (await maker("GET", guides)).data.find(row => row.state === "active");
assert.ok(existing);
const existingRules = (await maker("GET", guides + "/" + existing.id)).content;
const insurer = (await maker("GET", "/insurers")).data.find(item => item.lobs.includes("motor"));
assert.ok(insurer);
const newGuide = await maker("POST", guides, { guideline_code: "GUIDE-TEST" }, 201);
const rules = guides + "/" + newGuide.id;
await maker("PUT", rules + "/rules", { override: [], disclosure: [] }, 204);
await maker("POST", rules + "/validate", {}, 422);
await maker("PUT", rules + "/rules", existingRules, 204);
await maker("POST", rules + "/validate", {});
await maker("PUT", rules + "/rules", existingRules, 409);
await maker("POST", rules + "/publish", { valid_from: "2031-01-01" }, 403);

const insurer_id = insurer.id;
const override = await maker("POST", overrides, {
  insurer_id, override_code: "OD-E2E", guideline_id: existing.id, rounding_policy: "END_HALF_UP",
}, 201);
const adjust = overrides + "/" + override.id;
await maker("PUT", adjust + "/rows", { od: [], parameters: [
  { vehicle_class_code: "*", parameter_key: "cpa_amount", parameter_value: "1.00", value_unit: "rupees" },
] }, 204);
const blocked = await maker("POST", adjust + "/validate", {}, 422);
assert.equal(blocked.code, "guideline_violation");
const changes = { od: [{ vehicle_class_code: "private-car", override_mode: "discount_percent", override_value: "10.000" }],
  parameters: [] };
await maker("PUT", adjust + "/rows", changes, 204);
await maker("POST", adjust + "/validate", {});
await maker("PUT", adjust + "/rows", changes, 409);
await checker("POST", adjust + "/publish", { valid_from: date, valid_to: "2029-12-31" }, 422);
await checker("POST", adjust + "/publish", { valid_from: date });
const before = await member("GET", bundle + date);
assert.equal(before.insurer_rounding[insurer_id], "END_HALF_UP");
const compared = { ...quote, as_of: date, columns: [{}, { insurer_id }, { insurer_id, rounding: "LINE_HALF_UP" }] };
const refusedColumn = await member("POST", "/comparisons/calculate", compared, 403);
assert.deepEqual(Object.keys(refusedColumn.errors), ["columns.2.rounding"]);
const refusedTop = await member("POST", "/comparisons/calculate",
  { ...quote, as_of: date, rounding: "END_HALF_UP", columns: [{}, { insurer_id }] }, 403);
assert.deepEqual(Object.keys(refusedTop.errors), ["rounding"]);
const comparison = await maker("POST", "/comparisons/calculate", compared);
const [standard, discounted, explicit] = comparison.columns;
assert.equal(standard.meta.rounding, "WHOLE_RUPEE_HALF_UP");
assert.equal(discounted.meta.rounding, "END_HALF_UP");
assert.equal(explicit.meta.rounding, "LINE_HALF_UP");
assert.equal(discounted.meta.pricing_source, "insurer_override");
assert.notEqual(discounted.totals.total_od, standard.totals.total_od);
assert.equal(discounted.totals.total_tp, standard.totals.total_tp);
await checker("POST", rules + "/publish", { valid_from: "2031-01-01" });
const after = await member("GET", bundle + "2031-01-01");
assert.equal(after.guideline.guidelineCode, "GUIDE-TEST");
assert.equal(after.insurer_rounding[insurer_id], undefined);
assert.equal(after.insurer_overrides[insurer_id], undefined);
const fallback = await member("POST", calculate, { ...quote, insurer_id, as_of: "2031-01-01" });
assert.equal(fallback.meta.rounding, "WHOLE_RUPEE_HALF_UP");
assert.equal(fallback.meta.pricing_source, "base_tariff");
const replay = await member("POST", calculate, { ...quote, insurer_id, as_of: date });
assert.deepEqual(replay, discounted);
await maker("PATCH", "/insurers/" + insurer_id, { is_active: false });
assert.equal((await member("GET", bundle + date)).insurer_overrides[insurer_id], undefined);
console.log("Guideline locks, mixed insurer defaults, historical replay and inactive insurers passed");

// TAR-01 (specs/17 LLD "Tests"): two publishes over the same dates at once. Both commit here, so this runs only
// in the disposable database; the publishes are serialised by the timeline lock and the one that comes second
// meets the first as the open card it would overlap (the exclusion constraint is the backstop).
const race = "2032-01-01";
const racers = [];
for (const suffix of ["A", "B"]) {
  const card = await maker("POST", cards, { rate_card_code: "RC-E2E-RACE-" + suffix }, 201);
  await maker("POST", cards + "/" + card.id + "/import", upload(rows));
  await maker("POST", cards + "/" + card.id + "/validate", {});
  racers.push(card);
}
const raced = await Promise.allSettled(racers.map(card => checker("POST", cards + "/" + card.id + "/publish", { valid_from: race })));
assert.equal(raced.filter(r => r.status === "fulfilled").length, 1);
const lost = raced.find(r => r.status === "rejected");
assert.match(String(lost?.reason?.message), / 409 validity_overlap /);
const winner = raced.find(r => r.status === "fulfilled").value;
assert.equal((await maker("GET", cards + "/" + rate.id)).valid_to, race);
assert.equal((await maker("GET", cards + "/published?on=" + race)).id, winner.id);
console.log("Concurrent publishes over the same dates: one published, one refused");
