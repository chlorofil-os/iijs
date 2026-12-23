/** The clamd client against a stand-in that speaks the protocol: what it sends, and that only a clear answer counts. */
import { once } from "node:events";
import { createServer, type AddressInfo, type Server } from "node:net";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { createClamdScanner } from "./clamd.js";

let server: Server | undefined;
afterEach(() => void server?.close());

/** Reads a whole INSTREAM request, then answers with `reply` (null: hangs up). */
async function clamd(reply: string | null) {
  const received: Buffer[] = [];
  server = createServer((socket) => {
    let pending = Buffer.alloc(0);
    let greeted = false;
    socket.on("data", (data) => {
      pending = Buffer.concat([pending, data as Buffer]);
      if (!greeted && pending.length >= 10) {
        expect(pending.subarray(0, 10).toString()).toBe("zINSTREAM\0");
        pending = pending.subarray(10);
        greeted = true;
      }
      while (greeted && pending.length >= 4) {
        const size = pending.readUInt32BE(0);
        if (size === 0) return void (reply === null ? socket.destroy() : socket.end(reply));
        if (pending.length < 4 + size) return;
        received.push(pending.subarray(4, 4 + size));
        pending = pending.subarray(4 + size);
      }
    });
    socket.on("error", () => undefined);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { scanner: createClamdScanner({ host: "127.0.0.1", port: (server.address() as AddressInfo).port }), received };
}
const file = (bytes: Buffer) => [Readable.from([bytes]), { mediaType: "application/pdf", sizeBytes: bytes.length }] as const;

describe("the clamd scanner", () => {
  it("sends the whole file in chunks and reads a clean answer", async () => {
    const bytes = Buffer.alloc(200_000, "calc");
    const { scanner, received } = await clamd("stream: OK\0");
    expect(await scanner.scan(...file(bytes))).toBe("clean");
    expect(Buffer.concat(received).equals(bytes)).toBe(true);
    expect(Math.max(...received.map((chunk) => chunk.length))).toBeLessThanOrEqual(65_536);
  });
  it("reports a found signature", async () => {
    const { scanner } = await clamd("stream: Eicar-Test-Signature FOUND\0");
    expect(await scanner.scan(...file(Buffer.from("x")))).toBe("infected");
  });
  it.each([["an error", "INSTREAM size limit exceeded. ERROR\0"], ["nothing", ""], ["a hang-up", null], ["nonsense", "stream: OK but FOUND nothing\0"]])("never calls a file clean after %s", async (_name, reply) => {
    const { scanner } = await clamd(reply);
    await expect(scanner.scan(...file(Buffer.from("x")))).rejects.toThrow();
  });
  it("rejects when no clamd is there", async () => {
    await expect(createClamdScanner({ host: "127.0.0.1", port: 1 }).scan(...file(Buffer.from("x")))).rejects.toThrow();
  });
});
