// WS-07 directory: public interface (specs/19 "## WS-07"). GET /capabilities, GET /me and the L1
// workspace list (list, get, create, delete) over the WS-01 store; the membership columns of
// workspace.workspaces (migration 0025) and their queries; provisioning per role
// (`ensureWorkspaces`, the declared port `WorkspaceProvisioner`, the `PartnerCreated` handler).
export { createDirectoryHandlers } from "./handlers.js";
export type { DirectoryHandlerOptions, DirectoryHandlers, DirectoryPorts } from "./handlers.js";
export { DEFAULT_CAPABILITIES, capabilities } from "./capabilities.js";
export type { AuthScheme, CapabilityOptions, Level } from "./capabilities.js";
export {
  SHARED_ROLE_NAMES,
  ensureWorkspaces,
  ownershipOf,
  provisionKey,
  provisionedWorkspaceId,
  roleProvisioner,
  writeEmptyRoot,
} from "./provision.js";
export type { EnsureDeps, ProvisionSpec, WorkspaceProvisioner } from "./provision.js";
export { MOUNTABLE_KINDS, MOUNTED_ROOT_TYPE, STAFF_KINDS, listFor, membershipOf } from "./repository.js";
export type { ListedWorkspace, Membership } from "./repository.js";
export { WORKSPACE_RETAINED, workspaceAnonymiser, workspaceExporter } from "./privacy.js";
export { subscribeDirectoryHandlers } from "./events.js";
