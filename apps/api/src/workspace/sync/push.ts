// WS-02 sync: push (contract operation syncPush, specs/19 "## WS-02" behaviour 1–4). One
// transaction per push on the locked workspace: each mutation is looked up by mutationId first
// (a processed one answers its stored outcome and nothing is re-applied), otherwise applied with
// WS-01's applyCardWrite and its outcome stored. Every card write draws the next value of the
// workspace change sequence inside this transaction, so the checkpoints are assigned in commit
// order (behaviour 2). Merge is per card record (conflictPolicy `client`): a stale baseRev is a
// conflict the client resolves (behaviour 4, doc 13 §3).
import { isPlainObject } from "../http.js";
import type { FieldError } from "../http.js";
import { DOCUMENT_LIMITS, ROOT_ID, TreeProblem, applyCardWrite, chars, recordProblem } from "../store/index.js";
import type { CardWrite, StoredOutcome, WorkspaceRepository, WorkspaceTx, WriteNote } from "../store/index.js";

/**
 * Checks one mutation against the caller's role before it is applied (WS-01 behaviour 5); throws a
 * TreeProblem (403 forbidden) to reject that mutation only, the rest of the batch still applies.
 */
export type PushAuthoriser = (tx: WorkspaceTx, record: CardWrite) => Promise<void>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A validated contract Mutation. */
export interface Mutation {
  mutationId: string;
  baseRev: string | null;
  record: CardWrite;
  /** Contract WriteMeta: the client tool call that made the write (WS-05 activity groups by it). */
  meta?: NonNullable<WriteNote["meta"]>;
}

/** Contract PushResponse. */
export interface PushResult {
  applied: Record<string, unknown>[];
  conflicts: Record<string, unknown>[];
  rejected: Record<string, unknown>[];
}

/** Why `meta` (optional) is not a contract WriteMeta, or null. */
function metaProblem(meta: unknown, at: string): FieldError | null {
  if (meta === undefined) return null;
  if (!isPlainObject(meta)) return { pointer: `${at}/meta`, detail: "meta must be an object" };
  const extra = Object.keys(meta).find((key) => !["tool", "auditId", "caller"].includes(key));
  if (extra !== undefined) return { pointer: `${at}/meta/${extra}`, detail: `${extra} is not allowed` };
  const fields: [string, number][] = [
    ["tool", 60],
    ["caller", 128],
    ["auditId", 128],
  ];
  for (const [key, max] of fields) {
    const value = meta[key];
    if (value === undefined && key === "auditId") continue;
    if (typeof value !== "string" || chars(value) > max) {
      return { pointer: `${at}/meta/${key}`, detail: `${key} must be a string of at most ${String(max)} characters` };
    }
  }
  return null;
}

/**
 * The mutations of a push body, or the 400 field error (a malformed body fails the whole push; a
 * well-formed mutation that breaks a tree rule is rejected on its own), or "too-many" (413).
 */
export function parsePush(body: unknown): Mutation[] | FieldError | "too-many" {
  const list = isPlainObject(body) ? body["mutations"] : undefined;
  if (!Array.isArray(list) || list.length === 0) return { pointer: "/mutations", detail: "mutations must be a non-empty array" };
  if (list.length > DOCUMENT_LIMITS.maxPushMutations) return "too-many";
  const out: Mutation[] = [];
  for (let i = 0; i < list.length; i++) {
    const at = `/mutations/${String(i)}`;
    const m: unknown = list[i];
    if (!isPlainObject(m)) return { pointer: at, detail: "mutation is not an object" };
    if (typeof m["mutationId"] !== "string" || !UUID.test(m["mutationId"])) {
      return { pointer: `${at}/mutationId`, detail: "mutationId must be a UUID" };
    }
    const baseRev = m["baseRev"];
    if (!("baseRev" in m) || (baseRev !== null && (typeof baseRev !== "string" || baseRev === "" || chars(baseRev) > 128))) {
      return { pointer: `${at}/baseRev`, detail: "baseRev must be a rev or null" };
    }
    const bad = recordProblem(m["record"]);
    if (bad !== null) return { pointer: `${at}/record${bad[0]}`, detail: bad[1] };
    const meta = metaProblem(m["meta"], at);
    if (meta !== null) return meta;
    const given = m["meta"] as { tool: string; auditId?: string; caller: string } | undefined;
    const written: Mutation = { mutationId: m["mutationId"], baseRev, record: m["record"] as CardWrite };
    if (given !== undefined) written.meta = { tool: given.tool, caller: given.caller, ...(given.auditId === undefined ? {} : { auditId: given.auditId }) };
    out.push(written);
  }
  return out;
}

/** Applies a push to workspace `ws`; null when the workspace does not exist. */
export async function push(
  repository: WorkspaceRepository,
  ws: string,
  mutations: readonly Mutation[],
  authorise?: PushAuthoriser,
): Promise<PushResult | null> {
  return repository.transact(ws, { write: true }, async (tx) => {
    const result: PushResult = { applied: [], conflicts: [], rejected: [] };
    let wrote = false;
    let rootWritten = false;
    for (const m of mutations) {
      const key = m.mutationId.toLowerCase();
      const known = await tx.findMutation(key);
      if (known !== null) {
        result[known.outcome].push(known.entry);
        continue;
      }
      let stored: StoredOutcome;
      try {
        if (authorise !== undefined) await authorise(tx, m.record);
        tx.annotate?.(m.meta === undefined ? {} : { meta: m.meta });
        const outcome = await applyCardWrite(tx, m.record, m.baseRev);
        if (outcome.kind === "applied") {
          stored = {
            outcome: "applied",
            entry: {
              mutationId: m.mutationId,
              id: outcome.id,
              rev: outcome.rev,
              ...(outcome.alsoDeleted === undefined ? {} : { alsoDeleted: outcome.alsoDeleted }),
            },
          };
          wrote = true;
          if (outcome.id === ROOT_ID) rootWritten = true;
        } else {
          stored = { outcome: "conflicts", entry: { mutationId: m.mutationId, current: outcome.current } };
        }
      } catch (error) {
        if (!(error instanceof TreeProblem)) throw error;
        stored = { outcome: "rejected", entry: { mutationId: m.mutationId, problem: error.body() } };
      }
      await tx.saveMutation(key, stored);
      result[stored.outcome].push(stored.entry);
    }
    if (wrote) {
      // The document revision follows every write; a root write carries the workspace title.
      const root = rootWritten ? await tx.getCard(ROOT_ID) : null;
      await tx.touch(root === null ? {} : { title: root.title });
    }
    return result;
  });
}
