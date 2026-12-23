// WS-07 provisioning: only workspaces whose root the web client mounts are created, so the
// framework never replaces a desk, board or tariff-board root with a seeded book.
import { describe, expect, it } from "vitest";
import { createInMemoryWorkspaceRepository } from "../store/index.js";
import { MOUNTED_ROOT_TYPE, ensureWorkspaces, provisionKey, provisionedWorkspaceId, roleProvisioner } from "./index.js";

const USER = "0193a1b2-c3d4-7e5f-8a6b-0123456789ab";

async function provision(roles: string[]) {
  const repository = createInMemoryWorkspaceRepository();
  const ids = await ensureWorkspaces({ repository, provisioner: roleProvisioner }, { userId: USER, roles });
  const roots = await Promise.all(ids.map(async (id) =>
    repository.transact(id, { write: false }, async (tx) => (await tx.getCard("root"))?.type ?? null)));
  return { ids, roots, repository };
}

describe("ensureWorkspaces", () => {
  it("creates the book of an agent with the mounted root type", async () => {
    const { ids, roots } = await provision(["agent"]);
    expect(ids).toEqual([provisionedWorkspaceId(provisionKey("book", USER))]);
    expect(roots).toEqual([MOUNTED_ROOT_TYPE]);
  });

  it.each([["partner"], ["operations"], ["finance"], ["tariff_admin"]])("gives %s a book too, and no workspace of another root", async (role) => {
    const { ids, roots, repository } = await provision([role]);
    expect([ids, roots]).toEqual([[provisionedWorkspaceId(provisionKey("book", USER))], [MOUNTED_ROOT_TYPE]]);
    for (const kind of ["desk", "board", "tariff-board"] as const) expect(await repository.getWorkspace(provisionedWorkspaceId(provisionKey(kind, USER)))).toBeNull();
  });

  it("gives nothing to a user without a role", async () => {
    expect((await provision([])).ids).toEqual([]);
  });

  it("gives a super admin only the book", async () => {
    const { roots } = await provision(["super_admin", "tariff_admin", "operations"]);
    expect(roots).toEqual([MOUNTED_ROOT_TYPE]);
  });
});
