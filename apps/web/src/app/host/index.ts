// WEB-01 host (specs/19 "## WEB-01"): the public interface of the host unit. It mounts the
// ChloroFilOS shell with calc-v2's types, wording and seed; the units above it (WEB-05 to WEB-12)
// take the runtime configuration, the texts and the type registry from here.
import type { ErrorInfo } from "@chlorofil-os/core";
import { type ChlorofilMount, type MountOptions, mountChlorofil } from "@chlorofil-os/react";
import { createSeed } from "../seed";
import { shellStrings } from "../strings";
import { type RuntimeConfig, useConfig } from "./config";
import { registerHostTypes, ROOT_TYPE } from "./register";

export { ConfigError, getConfig, loadConfig, parseConfig, type RuntimeConfig } from "./config";
export { ensureCards, type WantedCard } from "./ensure";
export { addSignOutEntries, registerSignOut } from "./sign-out";
export { registerType, ROOT_TYPE } from "./register";
export { type StringKey, t, tf } from "../strings";

/**
 * The `workspaceId` the framework's types require on the backend and an assistant endpoint. With
 * a backend the framework is always multi-workspace (decision 250): it takes the active workspace
 * from the contract surface's directory and does not send this id, which is only its fallback
 * for a backend whose directory it cannot read.
 * (confirm: an `assistant.endpoint` of its own is not made to follow the active workspace by the
 * framework, only the default endpoint on the backend is; such an endpoint gets this id.)
 */
const DIRECTORY_WORKSPACE_ID = "";

/**
 * The mount's `onError` (spec 09-architecture §5): logs every failure the shell shows, a card view
 * that threw, reported an error or failed to load, and a failed boot. The shell itself shows the
 * user each of them (the view's fallback with Reload, the boot's Try again), so no toast is added.
 */
export function logShellError(error: unknown, info: ErrorInfo): void {
  if (info.phase === "boot") {
    console.error("calc-v2: the workspace could not be opened.", error);
    return;
  }
  const where = [info.type, info.size, info.cardId].filter((part) => part !== undefined).join(" ");
  console.error(`calc-v2: a card view failed (${where === "" ? "unknown card" : where}).`, error);
}

/**
 * Mounts the shell into `el` with `cfg`: the contract surface as the backend, whose directory
 * lists the workspaces, the app's types with the built-in ones it keeps, no card numbers or ids in
 * the chrome, the domain wording, the seed of a fresh workspace, and `logShellError` for
 * failures. `cfg` becomes what `getConfig` returns. App card types register before this call.
 * Throws when the shell cannot be mounted (the framework's error); nothing is rendered then.
 *
 * Requests to the contract surface carry the session cookie because the app and both surfaces are
 * one origin (doc 20 §5), so no `credentials` is set.
 *
 * `extra.assistant`, when given, is the mount's `assistant` option as a unit above the host builds
 * it (WEB-12: the assistant held to its scope and tool allow-list); without it the host's own.
 */
export function mountApp(el: HTMLElement, cfg: RuntimeConfig, extra: { readonly assistant?: MountOptions["assistant"] } = {}): ChlorofilMount {
  useConfig(cfg);
  registerHostTypes();
  const options: MountOptions = {
    backend: { baseUrl: cfg.contractBase, workspaceId: DIRECTORY_WORKSPACE_ID },
    seed: createSeed({ assistant: cfg.assistant !== undefined }),
    rootType: ROOT_TYPE,
    builtInTypes: false,
    chrome: { numbers: false, cardIds: false },
    strings: shellStrings(),
    onError: logShellError,
    // `extra.assistant` wins; with neither it nor config.json's endpoint, the framework asks the
    // contract surface whether it serves the assistant.
    ...(extra.assistant !== undefined
      ? { assistant: extra.assistant }
      : cfg.assistant === undefined
      ? {}
      : { assistant: { endpoint: { baseUrl: cfg.assistant.endpoint, workspaceId: DIRECTORY_WORKSPACE_ID } } }),
  };
  mounted = mountChlorofil(el, options);
  return mounted;
}

let mounted: ChlorofilMount | undefined;

/** Titles a card through the shell's rename command: a view can name a card when it adds it, not later. */
export async function renameCard(cardId: string, title: string): Promise<void> {
  const done = await mounted?.commands?.callTool("workspace.card.rename", { cardId, title }, "ui");
  if (done?.isError === true) console.warn("calc-v2: a card was not titled.", done.content);
}
