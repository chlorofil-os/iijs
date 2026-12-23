// WS-07 directory: the `PartnerCreated` handler (specs/19 WS-07 behaviour 2, doc 14 §5):
// provisioning runs at first sign-in and when a partner is created, so the partner's login finds
// its desk at once. AP-00 subscribes it once it builds AP-16.
import type { Events } from "../../platform/events/index.js";
import type { WorkspaceRepository } from "../store/index.js";
import { ensureWorkspaces } from "./provision.js";
import type { WorkspaceProvisioner } from "./provision.js";

export function subscribeDirectoryHandlers(
  events: Events,
  deps: { repository: WorkspaceRepository; provisioner: WorkspaceProvisioner },
): void {
  events.subscribe("PartnerCreated", "WS-07.provision", async (event, _id, ctx) => {
    // The event names the partner's login; its role is partner. Idempotent: a retry, or a
    // sign-in that provisioned first, creates nothing. (confirm: roles taken from the event,
    // not re-read from IAM-01)
    await ensureWorkspaces(
      { repository: deps.repository.as(ctx.actor), provisioner: deps.provisioner },
      { userId: event.userId, roles: ["partner"] },
    );
  });
}
