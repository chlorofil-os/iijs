/**
 * AP-00 command line: the first super_admin of an installation, `node dist/create-admin.mjs --name <name>
 * --mobile <+91…> [--email <address>]`. It writes one active user and refuses once a super_admin exists:
 * the next ones are invited in the app. The user signs in with a code and must then add an authenticator.
 */
import { parseArgs } from "node:util";
import { sql } from "kysely";
import { createUsers } from "./iam/users/index.js";
import { audit } from "./platform/audit/index.js";
import { loadConfig } from "./platform/config/index.js";
import { createDb } from "./platform/db/index.js";

const { values } = parseArgs({ options: { name: { type: "string" }, mobile: { type: "string" }, email: { type: "string" } } });

async function main(): Promise<string> {
  const { name, mobile, email } = values;
  if (name === undefined || (mobile === undefined && email === undefined)) throw new Error("give --name and --mobile or --email");
  if (mobile !== undefined && !/^\+[1-9]\d{7,14}$/.test(mobile)) throw new Error("--mobile must be in the form +919876543210");
  const db = createDb(loadConfig(process.env));
  try {
    return await db.withTransaction({ kind: "system" }, async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtext('calc.create_admin'))`.execute(trx);
      const existing = await trx.selectFrom("iam.user_roles as r").innerJoin("iam.users as u", "u.user_id", "r.user_id")
        .select("u.user_id").where("r.role_name", "=", "super_admin").where("u.status", "in", ["active", "invited"]).limit(1).executeTakeFirst();
      if (existing) throw new Error("a super_admin already exists; invite further staff in the app");
      const user = await createUsers().createUser(trx, { fullName: name, status: "active", roles: ["super_admin"],
        ...(mobile === undefined ? {} : { mobile }), ...(email === undefined ? {} : { email }) });
      await audit(trx, { action: "first_admin_created", entityType: "user", entityId: user.userId });
      return user.userId;
    });
  } finally {
    await db.close();
  }
}

main().then(
  (userId) => console.log(`created super_admin ${userId}`),
  (error: unknown) => {
    console.error(`create-admin: ${error instanceof Error ? error.message : "failed"}`);
    process.exitCode = 1;
  },
);
