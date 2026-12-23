// WEB-01 host (specs/19 "## WEB-01" behaviour 8): the seed of a fresh workspace (`BootOptions.seed`).
// The framework runs it once, against a headless registry, for a workspace that has nothing stored;
// what it builds is saved at once and is not on the undo stack.
import { ASSISTANT_TYPE, type CommandRegistry, type JsonValue, ROOT_ID } from "@chlorofil-os/core";
import { t } from "./strings";

/** What the seed depends on in the runtime configuration. */
export interface SeedOptions {
  /** config.json names an assistant endpoint, so an assistant is served. */
  readonly assistant: boolean;
}

/** The `id` of a tool result's structured content, when it has one. */
function idOf(content: JsonValue | undefined): string | undefined {
  if (typeof content !== "object" || content === null || Array.isArray(content)) return undefined;
  const id = (content as { readonly [key: string]: JsonValue })["id"];
  return typeof id === "string" ? id : undefined;
}

/** Adds an assistant card to the root and docks it beside the stage; a refusal is a warning. */
async function seedAssistant(registry: CommandRegistry): Promise<void> {
  const created = await registry.callTool("workspace.card.create", { parentId: ROOT_ID, type: ASSISTANT_TYPE }, "ui");
  const assistantId = created.isError ? undefined : idOf(created.structuredContent);
  if (assistantId === undefined) {
    console.warn("calc-v2: the assistant was not added to the seeded book.", created.content);
    return;
  }
  const docked = await registry.callTool("ui.card.dock", { cardId: assistantId }, "ui");
  if (docked.isError) console.warn("calc-v2: the assistant was not docked.", docked.content);
}

/**
 * The seed: the root, which is the book, gets its title; an assistant is added and docked beside
 * the stage only when `options.assistant` says one is served (config.json's `assistant`), so a
 * deployment without a model (the API's `LLM_DRIVER=off`) seeds no card that cannot answer. A step
 * the registry refuses is skipped with a warning, so a workspace still opens without it.
 * (confirm: the specs name no other first content; the root's own type decides what else a fresh
 * book holds. A contract surface that advertises `features.assistant` without a config.json
 * `assistant` endpoint gets no seeded assistant; the user adds one from Plus.)
 */
export function createSeed(options: SeedOptions): (registry: CommandRegistry) => Promise<void> {
  return async (registry) => {
    const renamed = await registry.callTool("workspace.card.rename", { cardId: ROOT_ID, title: t("seed.bookTitle") }, "ui");
    if (renamed.isError) console.warn("calc-v2: the seeded book was not titled.", renamed.content);
    if (options.assistant) await seedAssistant(registry);
  };
}
