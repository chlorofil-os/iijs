/**
 * WS-03 stream tickets in `workspace.stream_tickets` (migration 0047), against the migrated dev
 * database as calc_app. Two stores over one database stand for two web nodes: a ticket issued on
 * node A opens a stream on node B (doc 20 §2 "SSE at scale": no sticky sessions), exactly once.
 */
import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../platform/config/index.js";
import { randomToken, sha256 } from "../../platform/crypto/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Database } from "../../platform/db/index.js";
import { STREAM_TICKET_SECONDS, createStreamTickets } from "./index.js";

const SYSTEM = { kind: "system" } as const;
let db: Database;
const workspaces: string[] = [];

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}

async function workspace(): Promise<string> {
  const id = randomUUID();
  await db.withTransaction(SYSTEM, (trx) =>
    trx.insertInto("workspace.workspaces").values({ workspace_id: id, title: "Stream ticket test", owner_user_id: null, provision_key: null, ui: null }).execute(),
  );
  workspaces.push(id);
  return id;
}

/** A ticket that expired a minute ago (calc_app may not update a ticket, so it is inserted so). */
async function expired(ws: string): Promise<string> {
  const ticket = randomToken();
  await db.withTransaction(SYSTEM, (trx) =>
    trx.insertInto("workspace.stream_tickets").values({
      ticket_hash: sha256(ticket), workspace_id: ws, session_id: randomUUID(), user_id: randomUUID(),
      issued_at: sql<string>`now() - interval '2 minutes'`, expires_at: sql<string>`now() - interval '1 minute'`,
    }).execute(),
  );
  return ticket;
}

const grantFor = (ws: string) => ({ ws, sessionId: randomUUID(), userId: randomUUID() });

beforeAll(() => {
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
});
afterAll(async () => {
  if (workspaces.length > 0) {
    await db.withTransaction(SYSTEM, (trx) => trx.deleteFrom("workspace.workspaces").where("workspace_id", "in", workspaces).execute());
  }
  await db.close();
});

describe("WS-03 stream tickets in the database", () => {
  it("a ticket issued on node A is redeemed on node B, once", async () => {
    const ws = await workspace();
    const nodeA = createStreamTickets(db);
    const nodeB = createStreamTickets(db);
    const grant = grantFor(ws);
    const { ticket, expiresAt } = await nodeA.issue(grant);
    expect(Date.parse(expiresAt) - Date.now()).toBeLessThanOrEqual(STREAM_TICKET_SECONDS * 1000 + 5000);
    expect(await nodeB.redeem(ticket, ws)).toEqual(grant);
    expect(await nodeA.redeem(ticket, ws)).toBeNull();
    expect(await nodeB.redeem(ticket, ws)).toBeNull();
  });

  it("of two concurrent redeems on two nodes exactly one gets the ticket", async () => {
    const ws = await workspace();
    const { ticket } = await createStreamTickets(db).issue(grantFor(ws));
    const answers = await Promise.all([createStreamTickets(db).redeem(ticket, ws), createStreamTickets(db).redeem(ticket, ws)]);
    expect(answers.filter((answer) => answer !== null)).toHaveLength(1);
  });

  it("stores only the ticket's hash and no credential", async () => {
    const ws = await workspace();
    const { ticket } = await createStreamTickets(db).issue(grantFor(ws));
    const rows = await db.withTransaction(SYSTEM, (trx) => trx.selectFrom("workspace.stream_tickets").selectAll().where("workspace_id", "=", ws).execute());
    expect(rows).toHaveLength(1);
    expect(rows[0]?.ticket_hash).toBe(sha256(ticket));
    expect(JSON.stringify(rows)).not.toContain(ticket);
  });

  it("refuses a ticket for another workspace and spends it", async () => {
    const ws = await workspace();
    const other = await workspace();
    const tickets = createStreamTickets(db);
    const { ticket } = await tickets.issue(grantFor(ws));
    expect(await tickets.redeem(ticket, other)).toBeNull();
    expect(await tickets.redeem(ticket, ws)).toBeNull();
  });

  it("refuses an expired ticket, an unknown one and a malformed one", async () => {
    const ws = await workspace();
    const tickets = createStreamTickets(db);
    const ticket = await expired(ws);
    expect(await tickets.redeem(ticket, ws)).toBeNull();
    const rows = await db.withTransaction(SYSTEM, (trx) => trx.selectFrom("workspace.stream_tickets").select("ticket_hash").where("workspace_id", "=", ws).execute());
    expect(rows).toEqual([]);
    expect(await tickets.redeem("unknown-ticket-0123456789", ws)).toBeNull();
    expect(await tickets.redeem("not a ticket", ws)).toBeNull();
  });

  it("an issue removes expired tickets", async () => {
    const ws = await workspace();
    const tickets = createStreamTickets(db);
    const ticket = await expired(ws);
    await tickets.issue(grantFor(ws));
    const hashes = await db.withTransaction(SYSTEM, (trx) =>
      trx.selectFrom("workspace.stream_tickets").select("ticket_hash").where("workspace_id", "=", ws).execute(),
    );
    expect(hashes.map((row) => row.ticket_hash)).not.toContain(sha256(ticket));
    expect(hashes).toHaveLength(1);
  });

  it("is closed to every actor but the system actor", async () => {
    const ws = await workspace();
    await createStreamTickets(db).issue(grantFor(ws));
    const seen = await db.withTransaction({ kind: "authentication" }, (trx) =>
      trx.selectFrom("workspace.stream_tickets").select("ticket_hash").where("workspace_id", "=", ws).execute(),
    );
    expect(seen).toEqual([]);
  });
});
