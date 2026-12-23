// CC-03 tariff: RateCardRegistry, a plain in-memory map of cards (specs/15 "## CC-03" behaviour 8).
// It holds the cards handed to it and does no fetching: the browser loads through WEB-03, Node through TAR-04.
import { joinKey } from "./rate-card.js";
import type { RateCard } from "./rate-card.js";

/**
 * Cards keyed by `(rateCardCode, checksum)`.
 * (confirm) The specs name the key only; `add` and `get` are the smallest interface that serves it.
 */
export class RateCardRegistry {
  readonly #cards = new Map<string, RateCard>();

  /** Holds `card` under its code and checksum; a card already held under that key is replaced. */
  add(card: RateCard): void {
    this.#cards.set(joinKey(card.rateCardCode, card.checksum), card);
  }

  /** The card held under the key, or undefined: the registry never loads one. */
  get(rateCardCode: string, checksum: string): RateCard | undefined {
    return this.#cards.get(joinKey(rateCardCode, checksum));
  }
}
