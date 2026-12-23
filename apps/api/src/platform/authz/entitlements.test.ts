import { expect, it } from "vitest";
import { MODULES, canStart } from "./entitlements.js";

const session = { tenantId: "a", epoch: 1, activeMember: true };
const all = new Set(MODULES);
const snapshot = { ...session, revision: 1, active: true, installed: all, enabled: all, included: all, ready: all };

it("rejects cross-business and stale sessions", () => {
  expect(canStart(snapshot, session, "calculator")).toBe(true);
  for (const change of [{ tenantId: "b" }, { epoch: 0 }, { activeMember: false }]) {
    expect(canStart(snapshot, { ...session, ...change }, "calculator")).toBe(false);
  }
});

it("a module grant cannot bypass a missing dependency", () => {
  const missing = new Set(MODULES);
  missing.delete("partners");
  for (const key of ["installed", "enabled", "included", "ready"] as const) {
    const limited = { ...snapshot, [key]: missing };
    expect(canStart(limited, session, "payouts")).toBe(false);
    expect(canStart(limited, session, "policies")).toBe(true);
  }
});

it("suspends dependent quotations without discarding the configured preference", () => {
  const enabled = new Set(MODULES);
  enabled.delete("calculator");
  expect(canStart({ ...snapshot, enabled }, session, "quotations")).toBe(false);
  expect(enabled.has("quotations")).toBe(true);
  enabled.add("calculator");
  expect(canStart({ ...snapshot, enabled }, session, "quotations")).toBe(true);
});
