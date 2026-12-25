/** WEB-08 operations: the public interface: the card types, and which of them a person starts with. */
import { registerType, type WantedCard } from "../../host";
import { BOARD_TOOLS, BOARD_TYPE, DESK_TOOLS, DESK_TYPE } from "./data";
import { operationTypes } from "./types";

export { BOARD_TYPE, DESK_TYPE, emptyRecord, POLICY_TYPE, type RecordData, type RecordType } from "./data";

let registered = false;

/** Call before `mountApp`. */
export function registerOperationTypes(): void {
  if (registered) return;
  for (const def of operationTypes()) registerType(def);
  registered = true;
}

/** The cards that hold a person's tools; an agent has none. */
export function operationCards(roles: readonly string[]): readonly WantedCard[] {
  const tools = Object.entries(BOARD_TOOLS).filter(([, allowed]) => allowed.some((role) => roles.includes(role))).map(([type]) => ({ type }));
  return [...(tools.length === 0 ? [] : [{ type: BOARD_TYPE, children: tools }]), ...(roles.includes("partner") ? [{ type: DESK_TYPE, children: [...DESK_TOOLS.map((type) => ({ type })), { type: "statement" }] }] : [])];
}
