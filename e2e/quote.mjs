// Development only. Run against a disposable, seeded installation. Writes a quote and hides it.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { request } from "playwright-core";

const baseURL = process.env.PUBLIC_ORIGIN;
assert.equal(process.env.NODE_ENV, "development");
assert.ok(baseURL);
const api = await request.newContext({ baseURL, ignoreHTTPSErrors: process.env.DEV_PRIVATE_CA === "1" });
const quotes = "/api/v1/quotes";
try {
  assert.equal((await api.get(quotes)).status(), 401);
  assert.equal((await api.get("/api/chlorofil/workspaces")).status(), 401);
  const login = await api.post("/api/v1/auth/dev/sign-in", { data: { kind: "cookie" }, headers: { origin: baseURL } });
  assert.equal(login.status(), 200);
  const csrf = (await api.storageState()).cookies.find(c => c.name === "__Host-calc_csrf");
  assert.ok(csrf);
  const headers = { origin: baseURL, "x-csrf-token": csrf.value };
  // The dev sign-in is a super_admin, one of the two roles that may set an explicit rounding.
  assert.ok((await (await api.get("/api/v1/me")).json()).roles.includes("super_admin"));
  const workspaces = "/api/chlorofil/workspaces";
  const w = { id: randomUUID(), title: "Quote test" };
  assert.equal((await api.post(workspaces, { data: w })).status(), 403);
  assert.equal((await api.post(workspaces, { data: w, headers })).status(), 201);
  assert.equal((await api.get(workspaces + "/" + w.id + "/sync/pull")).status(), 200);
  const data = { vehicle_class: "private-car", policy_variant: "comprehensive", as_of: "2026-12-21",
    inputs: { vehicle_age: "new", zone: "A", fuel: "non-ev", cc_band: 1, insured_value: "500000" } };
  const bundle = await api.get("/api/v1/tariff/bundle?on=" + data.as_of);
  assert.equal(bundle.status(), 200);
  assert.equal((await api.get(bundle.url(), { headers: { "if-none-match": bundle.headers().etag } })).status(), 304);
  const published = await bundle.json();
  assert.equal(published.ncb_transfer_enabled, false);
  assert.equal(published.rate_card_rounding, "LINE_HALF_UP");
  assert.deepEqual(published.insurer_rounding, {});
  const schema = await (await api.get("/api/v1/vehicle-classes/private-car/schema")).json();
  assert.ok(schema.fields && !schema.fields.some(f => f.field === "inputs.ncb_transfer"));
  const transfer = { ...data, inputs: { ...data.inputs, ncb_transfer: true, ncb_pct: 25 } };
  assert.equal((await api.post(quotes + "/calculate", { data: transfer, headers })).status(), 422);
  const compare = await api.post("/api/v1/comparisons/calculate", { headers,
    data: { ...data, rounding: "END_HALF_UP", columns: [{}, { rounding: "WHOLE_RUPEE_HALF_UP" }] } });
  assert.equal(compare.status(), 200);
  const { columns } = await compare.json();
  assert.deepEqual(columns.map(c => c.meta.rounding), ["END_HALF_UP", "WHOLE_RUPEE_HALF_UP"]);
  assert.match(columns[1].totals.final_premium, /\.00$/);
  assert.ok(columns[1].lines.some(l => l.code === "round_off" && !l.tax_group));
  const base = await (await api.post(quotes + "/calculate", { data, headers })).json();
  assert.equal(base.meta.rounding, "LINE_HALF_UP");
  const historical = await (await api.post(quotes + "/calculate", {
    data: { ...data, as_of: "2024-05-01" }, headers })).json();
  assert.notEqual(historical.meta.rate_card_checksum, base.meta.rate_card_checksum);
  assert.notEqual(historical.meta.guideline_checksum, base.meta.guideline_checksum);
  data.rounding = "WHOLE_RUPEE_HALF_UP";
  const preview = await api.post(quotes + "/calculate", { data, headers });
  assert.equal(preview.status(), 200);
  const calculated = await preview.json();
  const body = { ...data, source_card_id: randomUUID(), source_workspace_id: w.id,
    client_request_id: randomUUID() };
  const forged = await api.post(quotes, { data: { ...body, final_premium: "1.00" }, headers });
  assert.equal(forged.status(), 422);
  const save = () => api.post(quotes, { data: body, headers: { ...headers, "idempotency-key": body.client_request_id } });
  const pair = await Promise.all([save(), save()]);
  assert.deepEqual(pair.map(r => r.status()).sort(), [200, 201]);
  const [a, b] = await Promise.all(pair.map(r => r.json()));
  assert.equal(a.id, b.id);
  const url = quotes + "/" + a.id;
  const saved = await (await api.get(url)).json();
  assert.equal(saved.final_premium, calculated.totals.final_premium);
  assert.equal(saved.rounding_policy, "WHOLE_RUPEE_HALF_UP");
  assert.deepEqual(saved.gst, calculated.totals.gst);
  assert.deepEqual(calculated, columns[1]);
  assert.notEqual(saved.final_premium, "1.00");
  assert.deepEqual(saved.lines, calculated.lines);
  assert.deepEqual(saved.disclosure_sections, calculated.totals.disclosure_sections);
  const modules = "/api/v1/settings/modules";
  const state = await (await api.get(modules)).json();
  const patch = (revision, changes, preview = true) => api.patch(modules, { headers, data: { revision, changes, preview, reason: "Development module test" } });
  const previewOff = await patch(state.revision, { calculator: false });
  assert.equal(previewOff.status(), 200);
  assert.deepEqual((await previewOff.json()).affected, ["calculator", "quotations"]);
  assert.equal((await patch(state.revision, { payouts: true, commissions: false })).status(), 422);
  assert.equal((await patch(state.revision + 1, { calculator: false })).status(), 409);
  assert.deepEqual(await (await api.get(modules)).json(), state);
  const share = await api.post(url + "/share", { headers, data: { channel: "whatsapp", to: "9000000000" } });
  if (share.status() !== 409) assert.equal(share.status(), 200);
  const list = async () => (await (await api.get(quotes)).json()).data.some(q => q.id === a.id);
  assert.equal(await list(), true);
  let pdf;
  for (let i = 0; i < 15; i++) {
    const result = await api.get(url + "/pdf");
    if (result.status() === 200) { pdf = await result.json(); break; }
    assert.equal(result.status(), 202);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  assert.ok(pdf, "PDF render did not finish");
  const retry = await (await save()).json();
  assert.equal(retry.pdf.status, "ready");
  assert.equal(retry.rounding_policy, saved.rounding_policy);
  assert.equal(retry.final_premium, saved.final_premium);
  const link = await api.post(url + "/share", { headers, data: { channel: "whatsapp", to: "9000000000" } });
  assert.equal(link.status(), 200);
  assert.equal(new URL((await link.json()).deep_link).host, "wa.me");
  const download = await api.get(pdf.url);
  assert.equal(download.status(), 200);
  assert.equal((await download.body()).subarray(0, 5).toString(), "%PDF-");
  for (let i = 0; i < 2; i++) assert.equal((await api.delete(url, { headers })).status(), 204);
  assert.equal(await list(), false);
  assert.equal((await api.get(url)).status(), 200);
  assert.equal((await api.delete(workspaces + "/" + w.id, { headers })).status(), 204);
  console.log("Quote calculation, retry, replay, PDF and history passed");
} finally {
  await api.dispose();
}
