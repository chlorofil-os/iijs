// WS-05 engagement: the order of the user feed locks (userevents.ts, OQ-87). A transaction takes
// the feed locks of all the users it writes events for in one ascending set; one asked for later
// that sorts before a lock already held is refused, so no two writers can wait on each other.
import { describe, expect, it } from "vitest";
import { feedLocksToTake } from "./userevents.js";

const A = "0a000000-0000-4000-8000-000000000000";
const B = "0b000000-0000-4000-8000-000000000000";
const C = "0c000000-0000-4000-8000-000000000000";

describe("feedLocksToTake", () => {
  it("takes each user once, ascending, whatever order they are asked in", () => {
    expect(feedLocksToTake(new Set(), [C, A, B, A.toUpperCase()])).toEqual([A, B, C]);
  });

  it("skips the locks held and takes higher ones after them", () => {
    expect(feedLocksToTake(new Set([A, B]), [B, A])).toEqual([]);
    expect(feedLocksToTake(new Set([A]), [C, A])).toEqual([C]);
  });

  it("refuses one that sorts before a lock already held", () => {
    expect(() => feedLocksToTake(new Set([B]), [A])).toThrow(/ascending user id order/);
    expect(() => feedLocksToTake(new Set([B]), [C, A])).toThrow(/ascending user id order/);
  });
});
