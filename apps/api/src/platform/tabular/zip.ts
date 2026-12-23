/**
 * AP-17 tabular, the zip container of an XLSX workbook, on node:zlib alone.
 * Reading: the parts of an archive already measured by checkArchive (archive.ts), by name.
 * Writing: a streaming archive; a part of unknown size is deflated as it is written and closed
 * with a data descriptor, so no part is held whole. No zip64: an archive stays under 4 GiB.
 */
import { PassThrough } from "node:stream";
import { createDeflateRaw, crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { MAX_UNPACKED_BYTES } from "./archive.js";

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

interface PartLocation {
  method: number;
  from: number;
  packed: number;
}

/** Part names of an archive (leading `/` dropped) with where their data lies. */
export function zipParts(file: Buffer): Map<string, PartLocation> {
  const end = file.lastIndexOf(Buffer.from("504b0506", "hex"));
  if (end < 0 || end + 22 > file.length) throw new ZipError("no end of central directory");
  const count = file.readUInt16LE(end + 10);
  let at = file.readUInt32LE(end + 16);
  const parts = new Map<string, PartLocation>();
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > end || file.readUInt32LE(at) !== 0x02014b50) throw new ZipError("broken central directory");
    const nameLength = file.readUInt16LE(at + 28);
    const name = file.toString("utf8", at + 46, at + 46 + nameLength).replace(/^\/+/, "");
    const start = file.readUInt32LE(at + 42);
    if (start + 30 > file.length || file.readUInt32LE(start) !== 0x04034b50) throw new ZipError("broken local header");
    const from = start + 30 + file.readUInt16LE(start + 26) + file.readUInt16LE(start + 28);
    parts.set(name, { method: file.readUInt16LE(at + 10), from, packed: file.readUInt32LE(at + 20) });
    at += 46 + nameLength + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
  }
  return parts;
}

/** The unpacked bytes of one part, or undefined when the archive has no such part. */
export function readPart(file: Buffer, parts: Map<string, PartLocation>, name: string): Buffer | undefined {
  const part = parts.get(name.replace(/^\/+/, ""));
  if (part === undefined) return undefined;
  const data = file.subarray(part.from, part.from + part.packed);
  if (part.method === 0) return data;
  if (part.method !== 8) throw new ZipError(`unsupported compression method ${String(part.method)}`);
  return inflateRawSync(data, { maxOutputLength: MAX_UNPACKED_BYTES });
}

// Every part is dated 1980-01-01 00:00, so the same rows give the same bytes.
const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1;
const UTF8_NAMES = 0x0800;
const DATA_DESCRIPTOR = 0x0008;
const MAX_32 = 0xffffffff;

interface WrittenPart {
  name: Buffer;
  flags: number;
  crc: number;
  packed: number;
  size: number;
  offset: number;
}

function localHeader(name: Buffer, flags: number, crc: number, packed: number, size: number): Buffer {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(flags, 6);
  header.writeUInt16LE(8, 8);
  header.writeUInt16LE(DOS_TIME, 10);
  header.writeUInt16LE(DOS_DATE, 12);
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(packed, 18);
  header.writeUInt32LE(size, 22);
  header.writeUInt16LE(name.length, 26);
  return Buffer.concat([header, name]);
}

/** A part being written: text goes in, deflated bytes go out to the archive. */
export interface ZipPartWriter {
  write(text: string): void;
  end(): Promise<void>;
}

export class ZipWriter {
  readonly stream = new PassThrough();
  private offset = 0;
  private readonly written: WrittenPart[] = [];
  private open = false;

  private emit(bytes: Buffer): void {
    this.offset += bytes.length;
    if (this.offset > MAX_32) throw new ZipError("the archive would exceed 4 GiB");
    this.stream.write(bytes);
  }

  /** A part known in full: written with its sizes in the local header. */
  addPart(name: string, content: string): void {
    if (this.open) throw new ZipError("a streamed part is still open");
    const data = Buffer.from(content, "utf8");
    const packed = deflateRawSync(data);
    const entry: WrittenPart = { name: Buffer.from(name, "utf8"), flags: UTF8_NAMES, crc: crc32(data), packed: packed.length, size: data.length, offset: this.offset };
    this.emit(localHeader(entry.name, entry.flags, entry.crc, entry.packed, entry.size));
    this.emit(packed);
    this.written.push(entry);
  }

  /** A part of unknown size, deflated as it is written and closed with a data descriptor. */
  openPart(name: string): ZipPartWriter {
    if (this.open) throw new ZipError("a streamed part is still open");
    this.open = true;
    const entry: WrittenPart = { name: Buffer.from(name, "utf8"), flags: UTF8_NAMES | DATA_DESCRIPTOR, crc: 0, packed: 0, size: 0, offset: this.offset };
    this.emit(localHeader(entry.name, entry.flags, 0, 0, 0));
    const deflate = createDeflateRaw();
    deflate.on("data", (chunk: Buffer) => {
      entry.packed += chunk.length;
      this.emit(chunk);
    });
    const finished = new Promise<void>((resolve, reject) => {
      deflate.once("error", reject);
      deflate.once("end", () => {
        const descriptor = Buffer.alloc(16);
        descriptor.writeUInt32LE(0x08074b50, 0);
        descriptor.writeUInt32LE(entry.crc, 4);
        descriptor.writeUInt32LE(entry.packed, 8);
        descriptor.writeUInt32LE(entry.size, 12);
        this.emit(descriptor);
        this.written.push(entry);
        this.open = false;
        resolve();
      });
    });
    return {
      write: (text) => {
        const data = Buffer.from(text, "utf8");
        entry.crc = crc32(data, entry.crc);
        entry.size += data.length;
        if (entry.size > MAX_32) throw new ZipError("a part would exceed 4 GiB");
        deflate.write(data);
      },
      end: () => {
        deflate.end();
        return finished;
      },
    };
  }

  /** The central directory and its end record; the stream ends after them. */
  finish(): void {
    if (this.open) throw new ZipError("a streamed part is still open");
    const start = this.offset;
    for (const entry of this.written) {
      const header = Buffer.alloc(46);
      header.writeUInt32LE(0x02014b50, 0);
      header.writeUInt16LE(20, 4);
      header.writeUInt16LE(20, 6);
      header.writeUInt16LE(entry.flags, 8);
      header.writeUInt16LE(8, 10);
      header.writeUInt16LE(DOS_TIME, 12);
      header.writeUInt16LE(DOS_DATE, 14);
      header.writeUInt32LE(entry.crc, 16);
      header.writeUInt32LE(entry.packed, 20);
      header.writeUInt32LE(entry.size, 24);
      header.writeUInt16LE(entry.name.length, 28);
      header.writeUInt32LE(entry.offset, 42);
      this.emit(Buffer.concat([header, entry.name]));
    }
    const record = Buffer.alloc(22);
    record.writeUInt32LE(0x06054b50, 0);
    record.writeUInt16LE(this.written.length, 8);
    record.writeUInt16LE(this.written.length, 10);
    record.writeUInt32LE(this.offset - start, 12);
    record.writeUInt32LE(start, 16);
    this.emit(record);
    this.stream.end();
  }
}
