// WS-05 engagement, behaviour 4: the people directory. Contract listPeople: the `user` principals
// with access to the workspace (or to one card), each once, ordered by name, then id; names only
// (contract Person: id, name, avatarUrl), so no contact detail leaves IAM-01.
//
// `workspaceAudience` is the Audience AP-00 builds: the owner of a personal workspace and the
// active holders of the roles that share a staff workspace (the WS-07 membership columns of
// workspace.workspaces, migration 0025), names from IAM-01. Card-level grants and redeemed links
// (WS-04) join when that unit is built. (confirm: until then the people of a card are the people
// of its workspace) An archived workspace (WS-07, migration 0051) has nobody: the delivery jobs
// ask as `system`, which still sees its row, and its owner's account is gone.
import { sql } from "kysely";
import { isRoleName } from "../../platform/authz/index.js";
import type { Db } from "../../platform/db/index.js";
import { userNames } from "../../iam/users/index.js";
import type { Users } from "../../iam/users/index.js";
import type { Audience, Person } from "./types.js";

/** Most users one shared role lists (IAM-01 listUsers caps a page at 500). (confirm) */
const ROLE_PAGE = 500;

/** Contract order: by name, then id. */
export function byNameThenId(a: Person, b: Person): number {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Each person once (the first seen), ordered by name, then id. */
export function directory(people: readonly Person[]): Person[] {
  const seen = new Map<string, Person>();
  for (const person of people) if (!seen.has(person.id)) seen.set(person.id, { id: person.id, name: person.name });
  return [...seen.values()].sort(byNameThenId);
}

export function workspaceAudience(users: Pick<Users, "listUsers">): Audience {
  return {
    async people(trx: Db | null, workspaceId: string): Promise<Person[]> {
      if (trx === null) throw new Error("workspaceAudience needs the caller's transaction");
      const rows = await sql<{ owner_user_id: string | null; shared_role_names: string[] }>`
        select owner_user_id, shared_role_names from workspace.workspaces where workspace_id = ${workspaceId} and archived_at is null
      `.execute(trx);
      const row = rows.rows[0];
      if (row === undefined) return [];
      const people: Person[] = [];
      if (row.owner_user_id !== null) {
        const names = await userNames(trx, [row.owner_user_id]);
        const name = names.get(row.owner_user_id);
        if (name !== undefined) people.push({ id: row.owner_user_id, name });
      }
      for (const role of row.shared_role_names.filter(isRoleName)) {
        const holders = await users.listUsers(trx, { role, status: "active", limit: ROLE_PAGE });
        for (const user of holders) people.push({ id: user.userId, name: user.fullName });
      }
      return directory(people);
    },

    async archived(trx: Db | null, workspaceId: string): Promise<boolean> {
      if (trx === null) throw new Error("workspaceAudience needs the caller's transaction");
      const rows = await sql<{ is_archived: boolean }>`
        select archived_at is not null as is_archived from workspace.workspaces where workspace_id = ${workspaceId}
      `.execute(trx);
      return rows.rows[0]?.is_archived === true;
    },
  };
}
