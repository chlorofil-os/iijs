/**
 * AP-00 wiring of the IAM-10 ports (doc 14 §6): every module that holds PII of a user is asked on `DELETE /me`, and every
 * module that holds data of a user contributes to the export. No database: the ports are only registered here.
 */
import { describe, expect, it } from "vitest";
import type { Anonymiser, DataExporter } from "../iam/privacy/index.js";
import type { Database } from "../platform/db/index.js";
import { registerPrivacyPorts } from "./privacy.js";

describe("registerPrivacyPorts", () => {
  it("registers the Anonymiser of PRT-01, PRT-02, POL-01, QUO-02, WS-05 and WS-07 and the DataExporter of PRT-01, POL-01, QUO-02, COM-06, WS-07 and WS-05", () => {
    const anonymisers: Anonymiser[] = [];
    const exporters: DataExporter[] = [];
    const statementExporter: DataExporter = { name: "statement", export: async () => ({}) };
    registerPrivacyPorts(
      { registerAnonymiser: (port) => void anonymisers.push(port), registerDataExporter: (port) => void exporters.push(port) },
      { db: {} as Database, partners: { findByUser: async () => undefined }, statementExporter },
    );
    // WS-05 removes the user's own rows before WS-07 archives the user's workspaces.
    expect(anonymisers.map((port) => port.name)).toEqual(["partners", "kyc", "policyholders", "quotes", "notifications", "workspaces"]);
    expect(exporters.map((port) => port.name)).toEqual(["partner", "policyholders", "quotes", "statement", "workspaces", "notifications"]);
    expect(exporters).toContain(statementExporter);
  });
});
