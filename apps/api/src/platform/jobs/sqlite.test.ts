import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createPersonalQueue } from "./sqlite.js";

it("rolls back with the business write and fences stale personal workers", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const jobs = createPersonalQueue(db);
    db.exec("begin immediate");
    jobs.enqueue("pdf", "draft", {}, 1, 2);
    db.exec("rollback");
    expect(jobs.claim("pdf", 1, 5)).toBeUndefined();
    const id = jobs.enqueue("pdf", "issued", { version: 1 }, 2, 2);
    expect(jobs.enqueue("pdf", "issued", {}, 2, 2)).toBeNull();
    expect(jobs.claim("pdf", 1, 5)).toBeUndefined();
    const first = jobs.claim("pdf", 2, 5)!;
    expect(first.id).toBe(id);
    expect(jobs.heartbeat(first, 5, 5)).toBe(true);
    expect(jobs.claim("pdf", 9, 5)).toBeUndefined();
    const second = createPersonalQueue(db).claim("pdf", 10, 5)!;
    expect(second.attempts).toBe(2);
    expect(jobs.acknowledge(first, 11)).toBe(false);
    expect(jobs.retry(second, 11, 5, "timeout")).toBe(true);
    expect(jobs.claim("pdf", 20, 5)).toBeUndefined();
    expect(db.prepare("select state from platform__jobs").get()?.state).toBe("dead");
  } finally {
    db.close();
  }
});
