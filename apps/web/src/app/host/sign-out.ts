/** WEB-01 host: signing out as a command of the shell, shown on the root card: a toolbar button, a menu row and a palette entry. */
import { type CommandEntry, registerCommands, ROOT_ID } from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import { t } from "../strings";
import { ROOT_TYPE } from "./register";

const TOOL = "app.session.signOut";

/** Adds the entries; the shell hides them until the command exists. Call before `mountApp`. */
export function addSignOutEntries(): void {
  const entry: CommandEntry = { label: t("shell.signOut"), icon: { name: "log-out" }, when: (_data, _summary, card) => card.id === ROOT_ID, tool: { name: TOOL, args: {} } };
  registerCommands({ types: [ROOT_TYPE], toolbar: [entry], menu: [entry], palette: [entry] });
}

/** `signOut` ends the session and leaves the page. Only the person at the screen may call it. */
export async function registerSignOut(mount: ChlorofilMount, signOut: () => Promise<void>): Promise<void> {
  await mount.ready;
  mount.commands?.register({
    name: TOOL, title: t("shell.signOut"), description: "Ends this session and shows the sign-in page.", inputSchema: { type: "object", properties: {} } as const,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }, exposedTo: ["ui"],
    handler: async () => {
      await signOut();
      return null;
    },
  });
}
