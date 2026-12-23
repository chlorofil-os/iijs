// AP-07 audit, `GET /audit-log` query (specs/16 "## AP-07", behaviour 6; doc 06 §8: super_admin,
// filter by actor, entity type/id, action, period; cursor pagination). No database: the listing
// itself is tested in audit.test.ts.
import { describe, expect, it } from "vitest";
import type { Database } from "../db/index.js";
import { auditLogQuerySchema, auditLogRoute } from "./index.js";

const cursorOf = (id: string) => Buffer.from(id, "utf8").toString("base64url");

describe("auditLogQuerySchema", () => {
  it("takes the filters of behaviour 6 and a default page size", () => {
    const query = auditLogQuerySchema.parse({
      actor_user_id: "0193a1b2-c3d4-7e5f-8a6b-0123456789ab",
      entity_type: "payout_batch",
      entity_id: "0193a1b2-c3d4-7e5f-8a6b-ba9876543210",
      action: "settings.update",
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-31T23:59:59+05:30",
    });
    expect(query).toMatchObject({ entity_type: "payout_batch", action: "settings.update", "page[size]": 25 });
  });

  it("decodes the opaque cursor to an audit_log_id", () => {
    expect(auditLogQuerySchema.parse({ "page[after]": cursorOf("42") })["page[after]"]).toBe("42");
  });

  it("refuses a bad cursor, a page size out of range and an unknown filter", () => {
    for (const query of [
      { "page[after]": cursorOf("0") },
      { "page[after]": cursorOf("not-an-id") },
      { "page[size]": "0" },
      { "page[size]": "101" },
      { actor_user_id: "not-a-uuid" },
      { from: "yesterday" },
      { entity_type: "Payout Batch" },
      { user: "anyone" },
    ]) {
      expect(auditLogQuerySchema.safeParse(query).success, JSON.stringify(query)).toBe(false);
    }
  });
});

describe("auditLogRoute", () => {
  it("is GET /audit-log for super_admin only", () => {
    const route = auditLogRoute({} as Database);
    expect({ method: route.method, path: route.path, roles: route.roles }).toEqual({ method: "GET", path: "/audit-log", roles: ["super_admin"] });
  });
});
