// TAR-04 behaviour 6 (specs/17), migration 0058: a committed write to any header the bundle is resolved from sends
// NOTIFY tariff_change, which every process LISTENs for; a rolled-back write sends nothing. Each write here is an
// UPDATE that matches no row: a statement trigger fires all the same, and no data changes.
// Needs the migrated dev database (DATABASE_URL, as the AP-02 tests); runs in the dev box, never on a host.
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TARIFF_CHANGE_CHANNEL } from "./cache.js";

/** Each header table with a column to name in the UPDATE. */
const HEADERS: [table: string, column: string][] = [["tariff.cards", "rate_card_id"], ["tariff.guideline_cards", "guideline_id"],
  ["tariff.insurer_override_cards", "insurer_override_id"], ["catalog.insurers", "insurer_id"]];

function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (url === undefined || url === "") throw new Error("TAR-04 notify tests need DATABASE_URL (the migrated dev database)");
  return url;
}

let listener: pg.Client;
let writer: pg.Client;
let received: string[] = [];

/** The tariff_change notifications received since the last call: a short wait, then a round trip on the listener. */
async function drained(): Promise<string[]> {
  await new Promise(resolve => setTimeout(resolve, 50));
  await listener.query("select 1");
  const seen = received.filter(channel => channel === TARIFF_CHANGE_CHANNEL);
  received = [];
  return seen;
}

beforeAll(async () => {
  listener = new pg.Client({ connectionString: requireDatabaseUrl() });
  writer = new pg.Client({ connectionString: requireDatabaseUrl() });
  await Promise.all([listener.connect(), writer.connect()]);
  listener.on("notification", message => { received.push(message.channel); });
  await listener.query(`listen ${TARIFF_CHANGE_CHANNEL}`);
  await drained();
});

afterAll(async () => {
  await Promise.all([listener?.end(), writer?.end()]);
});

describe("NOTIFY tariff_change (migration 0058)", () => {
  for (const [table, column] of HEADERS) {
    it(`is sent once at the commit of a write to ${table}`, async () => {
      await writer.query("begin");
      await writer.query(`update ${table} set ${column} = ${column} where false`);
      await writer.query(`update ${table} set ${column} = ${column} where false`);
      expect(await drained()).toEqual([]);
      await writer.query("commit");
      expect(await drained()).toEqual([TARIFF_CHANGE_CHANNEL]);
    });

    it(`is not sent when a write to ${table} rolls back`, async () => {
      await writer.query("begin");
      await writer.query(`update ${table} set ${column} = ${column} where false`);
      await writer.query("rollback");
      expect(await drained()).toEqual([]);
    });
  }

  it("is not sent for a write to the rows of a card", async () => {
    await writer.query("begin");
    await writer.query("update tariff.own_damage_rates set rate_card_id = rate_card_id where false");
    await writer.query("commit");
    expect(await drained()).toEqual([]);
  });
});
