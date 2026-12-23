/**
 * AP-17 tabular, the size of an XLSX archive once unpacked. The workbook reader holds the shared texts in memory, so the archive
 * is measured before it is opened, by unpacking each part: the sizes an archive states about itself prove nothing. The parts
 * have to lie end to end, because the reader walks the file while the directory at its end is what is measured.
 */
import { promisify } from "node:util";
import { inflateRaw } from "node:zlib";
import { TabularFormatError } from "./types.js";

export const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;
const MAX_PARTS = 1000;
const inflate = promisify(inflateRaw);
const broken = (): TabularFormatError => new TabularFormatError(0, "not a readable XLSX workbook");

/** Refuses an archive that unpacks to more than `limit` bytes or whose directory and content differ. */
export async function checkArchive(file: Buffer, limit = MAX_UNPACKED_BYTES): Promise<void> {
  const end = file.lastIndexOf(Buffer.from("504b0506", "hex"));
  if (end < 0 || end + 22 > file.length) throw broken();
  const count = file.readUInt16LE(end + 10);
  const directory = file.readUInt32LE(end + 16);
  if (count > MAX_PARTS || directory > end) throw broken();
  const parts: { start: number; method: number; packed: number; described: boolean }[] = [];
  let at = directory;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > end || file.readUInt32LE(at) !== 0x02014b50) throw broken();
    parts.push({ start: file.readUInt32LE(at + 42), method: file.readUInt16LE(at + 10), packed: file.readUInt32LE(at + 20), described: (file.readUInt16LE(at + 8) & 8) !== 0 });
    at += 46 + file.readUInt16LE(at + 28) + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
  }
  parts.sort((a, b) => a.start - b.start);
  let next = 0;
  let left = limit;
  for (const [index, part] of parts.entries()) {
    if (part.start !== next || part.start + 30 > directory || file.readUInt32LE(part.start) !== 0x04034b50) throw broken();
    const from = part.start + 30 + file.readUInt16LE(part.start + 26) + file.readUInt16LE(part.start + 28);
    const to = from + part.packed;
    next = parts[index + 1]?.start ?? directory;
    if (to > next || next - to > (part.described ? 24 : 0)) throw broken();
    let size = part.packed;
    if (part.method === 8) {
      try {
        size = (await inflate(file.subarray(from, to), { maxOutputLength: left + 1 })).length;
      } catch (error) {
        if ((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") size = left + 1;
        else throw broken();
      }
    } else if (part.method !== 0) throw broken();
    left -= size;
    if (left < 0) throw new TabularFormatError(0, "the workbook is too large once unpacked");
  }
}
