/**
 * WEB-01 host: gives the open workspace the cards a person's roles call for, through the same commands a person uses. A card is
 * looked for by type and made once; one that is there stays as it is, wherever it was put.
 */
import { type CardNode, ROOT_ID } from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";

export interface WantedCard {
  readonly type: string;
  readonly children?: readonly WantedCard[];
}

const find = (node: CardNode, type: string): CardNode | undefined => node.children.find((child) => child.type === type && child.binned === undefined);
const nodeOf = (node: CardNode, id: string): CardNode | undefined => (node.id === id ? node : node.children.map((child) => nodeOf(child, id)).find((found) => found !== undefined));

async function ensure(mount: ChlorofilMount, parentId: string, wanted: readonly WantedCard[]): Promise<void> {
  for (const { type, children = [] } of wanted) {
    const held = () => {
      const tree = mount.store?.getState().tree;
      const parent = tree === undefined ? undefined : nodeOf(tree, parentId);
      return parent === undefined ? undefined : find(parent, type);
    };
    if (held() === undefined) {
      const made = await mount.commands?.callTool("workspace.card.create", { parentId, type }, "ui");
      if (made?.isError === true) console.warn(`calc-v2: the ${type} card was not added.`, made.content);
    }
    const card = held();
    if (card !== undefined) await ensure(mount, card.id, children);
  }
}

/** Resolves to the id of the first wanted card of type `show`, when there is one. */
export async function ensureCards(mount: ChlorofilMount, wanted: readonly WantedCard[], show?: string): Promise<string | undefined> {
  await mount.ready;
  await ensure(mount, ROOT_ID, wanted);
  const tree = mount.store?.getState().tree;
  return show === undefined || tree === undefined ? undefined : find(tree, show)?.id;
}
