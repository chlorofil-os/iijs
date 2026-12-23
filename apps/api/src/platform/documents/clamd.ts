/**
 * AP-10 documents: the scanner of doc 20 §4, a `clamd` spoken to over its own protocol (INSTREAM: the file in sized
 * chunks, one line back). Anything but a clear answer rejects, so the document stays unscanned and the job tries again.
 */
import { connect } from "node:net";
import type { ScanOutcome, Scanner } from "./scan.js";

const CHUNK_BYTES = 64 * 1024;
/** A 5 MB file scans in well under a second; a clamd that reloads its signatures answers within this. */
const TIMEOUT_MS = 60_000;
const MAX_REPLY_BYTES = 4096;

export function createClamdScanner(address: { host: string; port: number }): Scanner {
  return {
    name: "clamd",
    async scan(body): Promise<ScanOutcome> {
      const socket = connect(address);
      socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error("clamd did not answer in time")));
      const reply = new Promise<string>((resolve, reject) => {
        let text = "";
        socket.on("data", (data: Buffer) => {
          text += data.toString("latin1");
          if (text.length > MAX_REPLY_BYTES) socket.destroy(new Error("clamd answered with too much"));
        });
        socket.on("end", () => resolve(text));
        socket.on("error", reject);
        socket.on("close", () => reject(new Error("clamd closed the connection without an answer")));
      });
      reply.catch(() => undefined);
      const write = (data: Buffer): Promise<void> => new Promise((resolve, reject) => {
        socket.write(data, (error) => (error ? reject(error) : resolve()));
      });
      try {
        await write(Buffer.from("zINSTREAM\0"));
        for await (const part of body) {
          const bytes = Buffer.from(part as Uint8Array);
          for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
            const chunk = bytes.subarray(offset, offset + CHUNK_BYTES);
            const size = Buffer.alloc(4);
            size.writeUInt32BE(chunk.length);
            await write(Buffer.concat([size, chunk]));
          }
        }
        await write(Buffer.alloc(4));
        const answer = (await reply).replace(/\0/g, "").trim();
        if (answer === "stream: OK") return "clean";
        if (/^stream: .+ FOUND$/.test(answer)) return "infected";
        throw new Error("clamd could not scan the file");
      } finally {
        socket.destroy();
      }
    },
  };
}
