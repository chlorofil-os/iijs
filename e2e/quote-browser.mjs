// Development smoke test, run in the dev environment. Only the temporary workspace and synthetic quote created here are hidden.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";

const baseURL = process.env.PUBLIC_ORIGIN;
assert.equal(process.env.NODE_ENV, "development");
assert.ok(baseURL);
const browser = await chromium.launch({ executablePath: process.env.PDF_CHROMIUM_PATH });
const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: process.env.DEV_PRIVATE_CA === "1" });
const page = await context.newPage();
const api = context.request;
const workspace = { id: randomUUID(), title: "Quote browser test" };
const workspaces = "/api/chlorofil/workspaces";
const quotes = "/api/v1/quotes";
let headers, created, saved;
page.setDefaultTimeout(12000);
try {
  const response = await api.post("/api/v1/auth/dev/sign-in", { data: { kind: "cookie" }, headers: { origin: baseURL } });
  assert.equal(response.status(), 200);
  const csrf = (await context.cookies()).find(c => c.name === "__Host-calc_csrf");
  assert.ok(csrf);
  headers = { origin: baseURL, "x-csrf-token": csrf.value };
  assert.equal((await api.post(workspaces, { data: workspace, headers })).status(), 201);
  created = true;
  await page.goto("/#/w/" + workspace.id);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("New quote").waitFor();
  assert.ok(page.url().includes(workspace.id), "Browser must use the disposable workspace");
  await button("New quote").click();
  // The dev sign-in is a super_admin: the rounding override is offered (agents and customers only
  // see the read-only line).
  const rounding = page.getByLabel("Rounding override", { exact: true });
  assert.equal(await rounding.inputValue(), "");
  await page.locator("label").filter({ hasText: /^A$/ }).click();
  await page.locator("label").filter({ hasText: /^Non-EV$/ }).click();
  await page.getByLabel(/Vehicle age/).selectOption({ label: "New" });
  await page.getByLabel(/Engine capacity/).selectOption({ label: "Up to 1,000 cc" });
  await page.getByLabel(/Insured declared value/).fill("500000");
  assert.equal(await page.getByText("Transfer a no-claim bonus").count(), 0);
  const result = page.locator("aside").filter({ has: button("Get Quotation") });
  await result.getByText(/26,144\.08/).first().waitFor();
  await result.getByText("Rounding: each line to the paisa · tariff default", { exact: true }).waitFor();
  await rounding.selectOption("WHOLE_RUPEE_HALF_UP");
  await result.getByText(/26,144\.00/).first().waitFor();
  await result.getByText("Rounding: whole rupees · staff override", { exact: true }).waitFor();
  await result.getByText("Rounding adjustment", { exact: true }).first().waitFor();
  await result.getByText(/^\u2212\D*0\.08$/).first().waitFor();
  await result.getByText("GST 18%", { exact: true }).first().waitFor();
  await button("Get Quotation").click();
  const savedResponse = page.waitForResponse(r => new URL(r.url()).pathname === quotes && r.request().method() === "POST");
  await page.getByRole("dialog").getByRole("button", { name: "Get Quotation" }).click();
  const record = await savedResponse;
  assert.equal(record.status(), 201);
  saved = await record.json();
  assert.equal(record.request().postDataJSON().source_workspace_id, workspace.id);
  assert.equal(saved.rounding_policy, "WHOLE_RUPEE_HALF_UP");
  assert.equal(saved.final_premium, "26144.00");
  await result.getByText("Saved", { exact: true }).waitFor();
  await result.getByText("Rounding: whole rupees", { exact: true }).waitFor();
  await result.getByText(/26,144\.00/).first().waitFor();
  console.log("Browser preview, signed round-off, save and displayed snapshot passed");
} finally {
  try {
    if (saved) assert.equal((await api.delete(quotes + "/" + saved.id, { headers })).status(), 204);
    if (created) assert.equal((await api.delete(workspaces + "/" + workspace.id, { headers })).status(), 204);
  } finally {
    await browser.close();
  }
}
