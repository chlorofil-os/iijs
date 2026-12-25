// WS-01 store: public interface (specs/19 "## WS-01"). The L0 document and L1 card handlers, the
// workspace and card rows behind them (workspace.workspaces, migration 0012; workspace.cards and
// workspace.tombstones, migration 0018) and the tree rules WS-02 applies a push with
// (applyCardWrite). Access (behaviour 5) is checked through the injected WorkspaceAccess port
// (access.ts), filled by AP-00 from WS-07 memberships and WS-04 grants.
//
// The route layer (AP-05) mounts the handlers; WS-07 directory uses the repository for list,
// create and delete and DOCUMENT_LIMITS for /capabilities; WS-02 uses transact, changesAfter and
// applyCardWrite.
export { createStoreHandlers, ifMatchCondition, personalBook, repositoryOf, revHolds } from "./handlers.js";
export {
  NO_ACCESS,
  OWNER_VIEW,
  actionsOf,
  atLeast,
  heldOn,
  heldOnCard,
  isResponse,
  lineageOf,
  reaches,
  readableIds,
  roleTooLow,
  viewOf,
} from "./access.js";
export type { AccessSource, AccessView, Held, WorkspaceAccess } from "./access.js";
export type { StoreHandlerOptions, StoreHandlers } from "./handlers.js";
export { CHANGE_CHANNEL, createWorkspaceRepository } from "./repository.js";
export { createInMemoryWorkspaceRepository } from "./memory.js";
export {
  CARD_ID,
  ROOT_CAPABILITIES,
  ROOT_ID,
  ROOT_ORDER_KEY,
  ROOT_TYPE,
  TreeProblem,
  applyCardWrite,
  cardRecord,
  chars,
  recordProblem,
  tombstoneRecord,
} from "./tree.js";
export type { CardWrite, CardWriteResult } from "./tree.js";
export { DOCUMENT_LIMITS } from "./types.js";
export type {
  CardContent,
  CardRow,
  ChangePage,
  ChangeRow,
  RevCondition,
  StoredOutcome,
  TombstoneRow,
  WorkspaceKind,
  WorkspaceOwnership,
  WorkspaceRecord,
  WorkspaceRepository,
  WorkspaceTx,
  WriteNote,
  WriteOutcome,
} from "./types.js";
