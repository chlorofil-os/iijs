/**
 * WS-07, the IAM-10 ports against the migrated dev database: deleting an account archives the person's own workspaces,
 * after which nobody but the system actor reaches or changes them; the export holds only the caller's cards.
 */
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUsers } from "../../iam/users/index.js";
import { loadConfig } from "../../platform/config/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Actor, Database } from "../../platform/db/index.js";
import { createWorkspaceRepository } from "../store/index.js";
import { WORKSPACE_RETAINED, workspaceAnonymiser, workspaceExporter } from "./privacy.js";
import { ensureWorkspaces, roleProvisioner } from "./provision.js";

const SYSTEM: Actor = { kind: "system" };
const made: string[] = [];
let db: Database;

/** A user with a book that holds one client card. */
async function bookOf(client: string): Promise<{ actor: Actor; userId: string; ws: string }> {
  const { userId } = await db.withTransaction(SYSTEM, (trx) =>
    createUsers().createUser(trx, { fullName: "Workspace Test", mobile: `+9190${String(randomInt(1e7, 1e8))}`, status: "active", roles: ["agent"] }));
  const actor: Actor = { kind: "agent", userId };
  const repository = createWorkspaceRepository(db, actor);
  const [ws = ""] = await ensureWorkspaces({ repository, provisioner: roleProvisioner }, { userId, roles: ["agent"] });
  made.push(ws);
  await repository.transact(ws, { write: true }, (tx) =>
    tx.writeCard(randomUUID(), { parentId: "root", orderKey: "a1", type: "client", title: client, autoTitle: false, data: { name: client }, capabilities: {} }));
  return { actor, userId, ws };
}

const rowsSeen = (actor: Actor, ws: string) =>
  db.withTransaction(actor, async (trx) => {
    const { rows } = await sql<{ workspaces: number; cards: number }>`select (select count(*)::int from workspace.workspaces where workspace_id = ${ws}) as workspaces,
      (select count(*)::int from workspace.cards where workspace_id = ${ws}) as cards`.execute(trx);
    return rows[0];
  });

beforeAll(() => {
  const role = (name: string) => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (decodeURIComponent(url.username) !== name) url.searchParams.set("options", `-crole=${name}`);
    return url.toString();
  };
  db = createDb(loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "https://calc.example.in",
    DATABASE_URL: role("calc_app"), DATABASE_READONLY_URL: role("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  }));
});
afterAll(async () => {
  await db.withTransaction(SYSTEM, async (trx) => void (await trx.deleteFrom("workspace.workspaces").where("workspace_id", "in", made).execute()));
  await db.close();
});

describe("a deleted account", () => {
  it("archives the person's workspaces and leaves those of others", async () => {
    const [me, other] = [await bookOf("Asha Test"), await bookOf("Ravi Test")];
    expect(await db.withTransaction(me.actor, (trx) => workspaceAnonymiser().anonymise(trx, me.userId))).toEqual({ retained: [WORKSPACE_RETAINED] });
    expect(await rowsSeen(me.actor, me.ws)).toEqual({ workspaces: 0, cards: 0 });
    expect(await rowsSeen(SYSTEM, me.ws)).toEqual({ workspaces: 1, cards: 2 });
    expect(await rowsSeen(other.actor, other.ws)).toEqual({ workspaces: 1, cards: 2 });
    expect(await db.withTransaction(me.actor, (trx) => workspaceAnonymiser().anonymise(trx, me.userId))).toEqual({ retained: [] });
  });

  it("neither changes nor provisions an archived workspace again", async () => {
    const me = await bookOf("Asha Test");
    await db.withTransaction(me.actor, (trx) => workspaceAnonymiser().anonymise(trx, me.userId));
    await expect(createWorkspaceRepository(db).transact(me.ws, { write: true }, (tx) => tx.touch({ title: "Changed" }))).rejects.toThrow();
    await ensureWorkspaces({ repository: createWorkspaceRepository(db, me.actor), provisioner: roleProvisioner }, { userId: me.userId, roles: ["agent"] });
    expect(await rowsSeen(me.actor, me.ws)).toEqual({ workspaces: 0, cards: 0 });
  });

  it("archives nobody else's workspaces", async () => {
    const [me, other] = [await bookOf("Asha Test"), await bookOf("Ravi Test")];
    await expect(db.withTransaction(me.actor, (trx) => workspaceAnonymiser().anonymise(trx, other.userId))).rejects.toThrow(/only the owner/);
    expect(await rowsSeen(other.actor, other.ws)).toEqual({ workspaces: 1, cards: 2 });
  });
});

it("exports the caller's cards and no one else's", async () => {
  const [me] = [await bookOf("Asha Test"), await bookOf("Ravi Test")];
  const text = JSON.stringify(await workspaceExporter(db).export(me.userId));
  expect(text).toContain("Asha Test");
  expect(text).not.toContain("Ravi Test");
});
