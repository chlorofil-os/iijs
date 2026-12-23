// WEB-12 assistant-ui (specs/19 "## WEB-12"; doc 13 §4, §9 AI-3, AI-4): configures the framework's
// assistant card for quoting. The public interface is the assistant scope and the tool allow-list,
// registered at mount: `assistantOptions` gives the mount's `assistant` option, a provider held to
// the scope and the allow-list (scope.ts, tools.ts), which asks the user before a call that would
// erase what the user entered (confirm.ts). The turns go to WS-06
// (`POST /workspaces/{ws}/assistant/turns`), which holds the model key and never runs a tool.
import type { CommandRegistry } from "@chlorofil-os/core";
import type { AssistantOptions, ModelProvider } from "@chlorofil-os/core/assistant/provider.js";
import { providerResolves } from "@chlorofil-os/core/browser/providers/available.js";
import { createHttpProvider } from "@chlorofil-os/core/browser/providers/http.js";
import type { RuntimeConfig } from "../host";
import { guardedProvider } from "./scope";

export { ALLOWED_TOOLS, type AllowedTool } from "./tools";
export { SCOPE_TYPES } from "./scope";

/**
 * The workspace the shell has open: the one the location names (`#/w/<ws>`), else "" (the
 * directory's id, as the host mounts it).
 * (confirm: the framework gives the app no active workspace id (doc 13 N10); `calculator/save.ts`
 * reads the location the same way.)
 */
function activeWorkspaceId(): string {
  const match = /^#\/w\/([^/]+)/.exec(window.location.hash);
  if (match?.[1] === undefined) return "";
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return "";
  }
}

/**
 * The mount's `assistant` option: the HTTP provider of the turn endpoint, held to the scope and
 * the allow-list, one per workspace; or `false` when no assistant is served, so the shell offers
 * none. The endpoint is config.json's `assistant.endpoint`, else the contract surface, which serves
 * the assistant only when its `/capabilities` says so (asked once, before the mount; a failed
 * request is a no). `registry` returns the mounted registry once the shell booted.
 * (confirm: the framework takes the active workspace for the contract surface's endpoint only; an
 * own endpoint follows it here too, through the location.)
 */
export async function assistantOptions(
  cfg: Pick<RuntimeConfig, "contractBase" | "assistant">,
  registry: () => CommandRegistry | undefined,
): Promise<AssistantOptions> {
  const baseUrl = cfg.assistant?.endpoint ?? cfg.contractBase;
  if (cfg.assistant === undefined) {
    const served = await providerResolves({ endpoint: { baseUrl, workspaceId: "" }, requireFeature: true });
    if (!served) return false;
  }
  const byWorkspace = new Map<string, ModelProvider>();
  const inner = (workspaceId: string): ModelProvider => {
    let provider = byWorkspace.get(workspaceId);
    if (provider === undefined) {
      provider = createHttpProvider({ baseUrl, workspaceId });
      byWorkspace.set(workspaceId, provider);
    }
    return provider;
  };
  return { provider: guardedProvider(inner, activeWorkspaceId, registry) };
}
