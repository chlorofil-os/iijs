// WS-01 store: an in-memory WorkspaceRepository, the double the handler tests run against
// (no database). It keeps the semantics of the PostgreSQL repository: revision conditions, a
// document rev that starts at "0" and grows by one per write, one change sequence per workspace
// that every card write and tombstone draws from, ordering by (createdAt, id) and (orderKey, id).
// A transaction works on a copy of the workspace that replaces it only when `fn` resolves, and
// transactions on one workspace run one after the other (the row lock of the real one). A deleted
// workspace id is remembered and never created again (migration 0029).
import { compareSiblings } from "./tree.js";
import type {
  CardRow,
  StoredOutcome,
  TombstoneRow,
  WorkspaceRecord,
  WorkspaceRepository,
  WorkspaceTx,
  WriteOutcome,
  RevCondition,
} from "./types.js";

interface State {
  record: WorkspaceRecord;
  ui: Record<string, unknown> | null;
  sequence: number;
  cards: Map<string, CardRow>;
  tombstones: Map<string, TombstoneRow>;
  mutations: Map<string, StoredOutcome>;
}

function holds(condition: RevCondition, rev: string): boolean {
  switch (condition.kind) {
    case "absent":
      return rev === "0";
    case "any":
      return rev !== "0";
    case "oneOf":
      return rev !== "0" && condition.revs.includes(rev);
  }
}

const copy = <T>(value: T): T => structuredClone(value);

export function createInMemoryWorkspaceRepository(now: () => Date = () => new Date()): WorkspaceRepository {
  const states = new Map<string, State>();
  /** Ids of deleted workspaces (workspace.deleted_workspaces). */
  const deleted = new Set<string>();
  /** Per-workspace queue: the tail of the transactions started on it. */
  const locks = new Map<string, Promise<unknown>>();

  const stale = (state: State): WriteOutcome<never> => ({
    outcome: "stale",
    currentRev: state.record.rev === "0" ? null : state.record.rev,
  });

  const serialised = <T>(id: string, run: () => Promise<T>): Promise<T> => {
    const previous = locks.get(id) ?? Promise.resolve();
    const next = previous.then(run, run);
    locks.set(
      id,
      next.catch(() => undefined),
    );
    return next;
  };

  function txOf(work: State, created: boolean): WorkspaceTx {
    const at = (): string => now().toISOString();
    const nextSequence = (): string => String(++work.sequence);
    const live = (): CardRow[] => [...work.cards.values()];
    const children = (parentId: string): CardRow[] => live().filter((c) => c.parentId === parentId).sort(compareSiblings);

    return {
      workspaceId: work.record.id,
      created,
      documentRev: work.record.rev,
      sequence: String(work.sequence),
      getCard: async (id) => copy(work.cards.get(id) ?? null),
      getTombstone: async (id) => copy(work.tombstones.get(id) ?? null),
      listChildren: async (parentId) => copy(children(parentId)),
      listCards: async () => copy(live()),
      async subtreeIds(id) {
        if (!work.cards.has(id)) return [];
        const out: string[] = [];
        const walk = (cardId: string): void => {
          if (out.includes(cardId)) return;
          out.push(cardId);
          for (const child of children(cardId)) walk(child.id);
        };
        walk(id);
        return out;
      },
      async writeCard(id, content) {
        const prior = work.cards.get(id);
        const time = at();
        const row: CardRow = {
          ...copy(content),
          id,
          rev: nextSequence(),
          createdAt: prior?.createdAt ?? time,
          updatedAt: time,
        };
        if (row.tile === undefined) delete row.tile;
        if (row.binned === undefined) delete row.binned;
        work.cards.set(id, row);
        work.tombstones.delete(id);
        return copy(row);
      },
      async tombstoneCard(id) {
        const row: TombstoneRow = { id, rev: nextSequence(), deletedAt: at() };
        work.cards.delete(id);
        work.tombstones.set(id, row);
        return copy(row);
      },
      getUi: async () => copy(work.ui),
      async touch(change = {}) {
        const rev = String(Number(work.record.rev) + 1);
        const title = change.title !== undefined && change.title.trim() !== "" ? change.title : work.record.title;
        work.record = { ...work.record, rev, title, updatedAt: at() };
        if (change.ui !== undefined) work.ui = copy(change.ui);
        return rev;
      },
      findMutation: async (mutationId) => copy(work.mutations.get(mutationId) ?? null),
      async saveMutation(mutationId, stored) {
        work.mutations.set(mutationId, copy(stored));
      },
    };
  }

  const repository: WorkspaceRepository = {
    // One in-memory store: the actor changes nothing here (no row level security).
    as: () => repository,

    async listWorkspaces() {
      return [...states.values()]
        .map((state) => copy(state.record))
        .sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1));
    },

    async getWorkspace(id) {
      const state = states.get(id);
      return state === undefined ? null : copy(state.record);
    },

    transact(id, options, fn) {
      return serialised(id, async () => {
        let created = false;
        if (options.create !== undefined && !states.has(id) && !deleted.has(id)) {
          const time = now().toISOString();
          states.set(id, {
            record: { id, title: options.create.title, rev: "0", createdAt: time, updatedAt: time },
            ui: null,
            sequence: 0,
            cards: new Map(),
            tombstones: new Map(),
            mutations: new Map(),
          });
          created = true;
        }
        const state = states.get(id);
        if (state === undefined) return null;
        const work = copy(state);
        let result: Awaited<ReturnType<typeof fn>>;
        try {
          result = await fn(txOf(work, created));
        } catch (error) {
          // Rolled back: a workspace this transaction created is gone again.
          if (created) states.delete(id);
          throw error;
        }
        // Committed: the copy replaces the state.
        if (options.write || created) states.set(id, work);
        return result;
      });
    },

    deleteWorkspace(id, condition) {
      return serialised(id, async (): Promise<WriteOutcome<null>> => {
        const state = states.get(id);
        if (state === undefined) return { outcome: "missing" };
        if (condition !== undefined && !holds(condition, state.record.rev)) return stale(state);
        states.delete(id);
        deleted.add(id);
        return { outcome: "done", value: null };
      });
    },

    wasDeleted: async (id) => deleted.has(id),

    async changesAfter(id, after, limit, live) {
      const state = states.get(id);
      if (state === undefined) return null;
      const from = Number(after);
      const entries: { revision: number; row: CardRow | TombstoneRow; kind: "card" | "tombstone" }[] = [];
      for (const card of state.cards.values()) entries.push({ revision: Number(card.rev), row: card, kind: "card" });
      if (!live) for (const tombstone of state.tombstones.values()) entries.push({ revision: Number(tombstone.rev), row: tombstone, kind: "tombstone" });
      const changes = entries
        .filter((entry) => entry.revision > from)
        .sort((a, b) => a.revision - b.revision)
        .slice(0, limit + 1)
        .map((entry) =>
          entry.kind === "card"
            ? { kind: "card" as const, card: copy(entry.row as CardRow) }
            : { kind: "tombstone" as const, tombstone: copy(entry.row as TombstoneRow) },
        );
      return { changes, sequence: String(state.sequence) };
    },
  };
  return repository;
}
