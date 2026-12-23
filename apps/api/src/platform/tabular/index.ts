// AP-17 tabular: public interface (specs/16 "## AP-17"). One codec for imports and server-side
// exports (doc 04 §7: no client-side workbook generation): readRows and writeRows, CSV and XLSX,
// streaming in both directions; every cell read as a string; formula injection escaped on write.
import { buffer } from "node:stream/consumers";
import type { Readable } from "node:stream";
import { readCsv, writeCsv } from "./csv.js";
import type { ColumnDef, RowWriter, TabularFormat, TabularRow } from "./types.js";
import { readXlsx, writeXlsx } from "./xlsx.js";

export { escapeFormula, TabularFormatError } from "./types.js";
export type { ColumnDef, RowWriter, TabularFormat, TabularRow } from "./types.js";

/** Media types of the two formats, for the HTTP layer. */
export const TABULAR_MEDIA_TYPES: Readonly<Record<TabularFormat, string>> = Object.freeze({
  csv: "text/csv; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
});

/** Data rows of the first sheet, keyed by the header row; throws TabularFormatError with the row number. */
export function readRows(input: Readable, format: TabularFormat): AsyncIterable<TabularRow> {
  return format === "csv" ? readCsv(input) : readXlsx(input);
}

/** A writer with the header row already written; pipe `stream` out, `push` rows, then `end()`. */
export function writeRows(format: TabularFormat, columns: ColumnDef[]): RowWriter {
  return format === "csv" ? writeCsv(columns) : writeXlsx(columns);
}

/** A small table as one file in memory, for a download answered at once. Large exports stream with `writeRows`. */
export interface TableFile {
  bytes: Buffer;
  mediaType: string;
}

export async function tableFile(format: TabularFormat, columns: ColumnDef[], rows: readonly Record<string, unknown>[]): Promise<TableFile> {
  const writer = writeRows(format, columns);
  const bytes = buffer(writer.stream);
  for (const row of rows) await writer.push(Object.fromEntries(columns.map(({ key }) => [key, row[key] === null || row[key] === undefined ? "" : String(row[key])])));
  await writer.end();
  return { bytes: await bytes, mediaType: TABULAR_MEDIA_TYPES[format] };
}
