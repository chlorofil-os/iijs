// AP-02 db `listen` (specs/16 "## AP-02" behaviour 7, for TAR-04 behaviour 6): one dedicated connection for every
// channel of a process, a NOTIFY reaches the handlers of its channel only, a broken connection is opened again and
// every handler is then called once (a NOTIFY sent meanwhile is lost), and close() ends it for good.
// A stand-in for pg.Client: no database is needed.
import { EventEmitter } from "node:events";
import type pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createListener } from "./transaction.js";

class FakeClient extends EventEmitter {
  queries: string[] = [];
  ended = false;
  constructor(private readonly fail: boolean) { super(); }
  async connect(): Promise<void> { if (this.fail) throw new Error("connection refused"); }
  async query(text: string): Promise<void> { this.queries.push(text); }
  async end(): Promise<void> { this.ended = true; }
  notify(channel: string): void { this.emit("notification", { channel, payload: "", processId: 1 }); }
}

function harness(failures = 0) {
  const clients: FakeClient[] = [];
  let left = failures;
  const connect = () => {
    const client = new FakeClient(left-- > 0);
    clients.push(client);
    return client as unknown as pg.Client;
  };
  return { clients, listener: createListener("postgresql://calc_app@db/calc", connect) };
}

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); });

describe("Database.listen", () => {
  it("opens one connection for every channel and calls the handlers of the channel notified", async () => {
    const { clients, listener } = harness();
    const tariff = vi.fn();
    const other = vi.fn();
    listener.listen("tariff_change", tariff);
    listener.listen("other_change", other);
    await settle();
    expect(clients).toHaveLength(1);
    expect(clients[0].queries).toEqual(expect.arrayContaining(["listen tariff_change", "listen other_change"]));
    clients[0].notify("tariff_change");
    expect(tariff).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    await listener.close();
  });

  it("stops calling a handler once it is unsubscribed, and UNLISTENs with the last one", async () => {
    const { clients, listener } = harness();
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = listener.listen("tariff_change", first);
    const stopSecond = listener.listen("tariff_change", second);
    await settle();
    stopFirst();
    clients[0].notify("tariff_change");
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(clients[0].queries).not.toContain("unlisten tariff_change");
    stopSecond();
    await settle();
    expect(clients[0].queries).toContain("unlisten tariff_change");
    await listener.close();
  });

  it("refuses a channel that is not a lower-case identifier", () => {
    const { listener } = harness();
    expect(() => listener.listen("tariff_change; drop table x", () => {})).toThrow(/invalid channel/);
    expect(() => listener.listen("Tariff", () => {})).toThrow(/invalid channel/);
  });

  it("opens the connection again after it breaks, and then calls every handler once", async () => {
    const { clients, listener } = harness();
    const handler = vi.fn();
    listener.listen("tariff_change", handler);
    await settle();
    clients[0].emit("error", new Error("terminating connection"));
    await settle();
    expect(clients[0].ended).toBe(true);
    expect(clients).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(clients).toHaveLength(2);
    expect(clients[1].queries).toContain("listen tariff_change");
    expect(handler).toHaveBeenCalledTimes(1);
    clients[1].notify("tariff_change");
    expect(handler).toHaveBeenCalledTimes(2);
    await listener.close();
  });

  it("keeps trying with a growing delay while the database refuses", async () => {
    const { clients, listener } = harness(2);
    const handler = vi.fn();
    listener.listen("tariff_change", handler);
    await settle();
    expect(clients).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(clients).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(clients).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(clients).toHaveLength(3);
    expect(clients[2].queries).toContain("listen tariff_change");
    expect(handler).toHaveBeenCalledTimes(1);
    await listener.close();
  });

  it("ends the connection on close and never opens it again", async () => {
    const { clients, listener } = harness();
    listener.listen("tariff_change", () => {});
    await settle();
    await listener.close();
    expect(clients[0].ended).toBe(true);
    await vi.advanceTimersByTimeAsync(60000);
    expect(clients).toHaveLength(1);
    expect(() => listener.listen("tariff_change", () => {})).toThrow(/closed/);
  });

  it("opens no connection while nobody listens", async () => {
    const { clients, listener } = harness();
    await settle();
    expect(clients).toHaveLength(0);
    await listener.close();
  });
});
