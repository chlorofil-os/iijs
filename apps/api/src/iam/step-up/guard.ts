/** IAM-09 step-up, the guard: AP-05 `RouteGuards.stepUp`, built once per route at registration. */
import { principalOf } from "../../platform/authz/index.js";
import type { RouteHook } from "../../platform/http/index.js";
import type { StepUp } from "./service.js";

export function createStepUpGuard(stepUp: Pick<StepUp, "isRegistered" | "requireFresh">): (action: string) => RouteHook {
  return (action) => {
    if (!stepUp.isRegistered(action)) throw new Error(`step-up action "${action}" is not registered`);
    return (request) => stepUp.requireFresh(principalOf(request), action);
  };
}
