/** AP-17: files that are small to send and large to hold are refused before they are read. */
import { Readable } from "node:stream";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { checkArchive } from "./archive.js";
import { readRows, tableFile } from "./index.js";

/** An archive of one deflated part; `claim` is the unpacked size it states. */
function archive(content: Buffer, claim = content.length, gap = Buffer.alloc(0)): Buffer {
  const packed = deflateRawSync(content);
  const local = Buffer.alloc(31);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(claim, 22);
  local.writeUInt16LE(1, 26);
  const central = Buffer.alloc(47);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(claim, 24);
  central.writeUInt16LE(1, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length + packed.length + gap.length, 16);
  return Buffer.concat([local, packed, gap, central, end]);
}
const read = async (file: Buffer, format: "csv" | "xlsx") => {
  const rows = [];
  for await (const row of readRows(Readable.from([file]), format)) rows.push(row);
  return rows;
};

describe("the limits of a table file", () => {
  it("refuses an archive that unpacks past the limit, whatever size it states", async () => {
    await expect(checkArchive(archive(Buffer.alloc(1000)), 1000)).resolves.toBeUndefined();
    await expect(checkArchive(archive(Buffer.alloc(1001), 1), 1000)).rejects.toThrow("too large");
    await expect(read(archive(Buffer.alloc(65 * 1024 * 1024), 1), "xlsx")).rejects.toThrow("too large");
  });
  it("refuses content its directory does not list, and what is no archive", async () => {
    await expect(checkArchive(archive(Buffer.from("x"), 1, Buffer.alloc(40)))).rejects.toThrow("not a readable");
    for (const file of [Buffer.alloc(0), Buffer.from("PK"), Buffer.alloc(100, 0x50)]) await expect(checkArchive(file)).rejects.toThrow("not a readable");
  });
  it("still reads the workbooks it writes", async () => {
    const { bytes } = await tableFile("xlsx", [{ key: "a", header: "A" }], [{ a: "one" }, { a: "two" }]);
    expect((await read(Buffer.from(bytes), "xlsx")).map((row) => row.cells)).toEqual([{ A: "one" }, { A: "two" }]);
  });
  it("refuses a header of more than two hundred columns", async () => {
    const header = (count: number) => Buffer.from(`${Array.from({ length: count }, (_, index) => `c${String(index)}`).join(",")}\n1\n`);
    expect(await read(header(200), "csv")).toHaveLength(1);
    await expect(read(header(201), "csv")).rejects.toThrow("200 columns");
  });
});
