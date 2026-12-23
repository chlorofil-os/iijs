// AP-17 tabular, CSV (RFC 4180) reading and writing, streaming in both directions (specs/16
// "## AP-17"). No dependency: the format is small enough to parse here.
//
// Reading: UTF-8 (a leading BOM is dropped), comma separated, fields optionally in double quotes
// with "" as an escaped quote; CRLF or LF line ends; quoted fields may span lines. Writing: UTF-8
// with a BOM (so spreadsheet programs detect the encoding), CRLF line ends, a field quoted when
// it holds a comma, quote, CR or LF. (confirm: the BOM on output)
import { PassThrough } from "node:stream";
import type { Readable } from "node:stream";
import { checkColumns, checkHeaders, escapeFormula, formatCell, TabularFormatError, toCells } from "./types.js";
import type { ColumnDef, RowWriter, TabularRow } from "./types.js";

/** Longest field accepted, so one malformed quote cannot buffer the whole file. (confirm) */
const MAX_FIELD_LENGTH = 1_000_000;

/** Splits a character stream into records; yields each record with its 1-based number. */
async function* records(input: Readable): AsyncGenerator<{ number: number; fields: string[] }> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let fields: string[] = [];
  let field = "";
  let inQuotes = false;
  let quoteSeen = false; // the previous character was a quote inside a quoted field
  let fieldWasQuoted = false;
  let afterCr = false;
  let number = 0;
  let first = true;
  let pendingRecord = false;

  function endField(): void {
    fields.push(field);
    field = "";
    fieldWasQuoted = false;
  }

  function* feed(text: string): Generator<{ number: number; fields: string[] }> {
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index]!;
      if (first) {
        first = false;
        if (char === "﻿") continue;
      }
      if (afterCr) {
        afterCr = false;
        if (char === "\n") continue; // CRLF: the record already ended at CR
      }
      if (inQuotes) {
        if (quoteSeen) {
          quoteSeen = false;
          if (char === '"') {
            field += '"';
            continue;
          }
          inQuotes = false; // closing quote; fall through with this character
        } else if (char === '"') {
          quoteSeen = true;
          continue;
        } else {
          field += char;
          if (field.length > MAX_FIELD_LENGTH) throw new TabularFormatError(number + 1, "field too long");
          continue;
        }
      }
      if (char === '"') {
        if (field !== "" || fieldWasQuoted) throw new TabularFormatError(number + 1, "quote inside an unquoted field");
        inQuotes = true;
        fieldWasQuoted = true;
        pendingRecord = true;
        continue;
      }
      if (char === ",") {
        endField();
        pendingRecord = true;
        continue;
      }
      if (char === "\r" || char === "\n") {
        afterCr = char === "\r";
        endField();
        number += 1;
        const record = fields;
        fields = [];
        pendingRecord = false;
        yield { number, fields: record };
        continue;
      }
      if (fieldWasQuoted) throw new TabularFormatError(number + 1, "text after a closing quote");
      field += char;
      pendingRecord = true;
      if (field.length > MAX_FIELD_LENGTH) throw new TabularFormatError(number + 1, "field too long");
    }
  }

  try {
    for await (const chunk of input) {
      const text = typeof chunk === "string" ? chunk : decoder.decode(chunk as Uint8Array, { stream: true });
      yield* feed(text);
    }
    yield* feed(decoder.decode());
  } catch (error) {
    if (error instanceof TabularFormatError) throw error;
    if (error instanceof TypeError) throw new TabularFormatError(number + 1, "not valid UTF-8", { cause: error });
    throw error;
  }
  if (inQuotes && !quoteSeen) throw new TabularFormatError(number + 1, "unterminated quoted field");
  if (pendingRecord || field !== "" || fields.length > 0) {
    endField();
    number += 1;
    yield { number, fields };
  }
}

function isBlank(fields: readonly string[]): boolean {
  return fields.every((value) => value === "");
}

export async function* readCsv(input: Readable): AsyncGenerator<TabularRow> {
  let headers: string[] | undefined;
  for await (const { number, fields } of records(input)) {
    if (headers === undefined) {
      if (isBlank(fields)) throw new TabularFormatError(number, "the header row is empty");
      headers = checkHeaders(fields);
      continue;
    }
    if (isBlank(fields)) continue; // blank lines carry no data
    yield { rowNumber: number, cells: toCells(headers, fields, number) };
  }
  if (headers === undefined) throw new TabularFormatError(0, "the file is empty");
}

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function writeCsv(columns: readonly ColumnDef[]): RowWriter {
  checkColumns(columns);
  const stream = new PassThrough();
  let rowNumber = 1;
  let ended = false;
  stream.write("﻿" + columns.map((column) => csvField(escapeFormula(column.header))).join(",") + "\r\n");
  return {
    stream,
    push(row) {
      if (ended) throw new TabularFormatError(rowNumber + 1, "row pushed after end");
      rowNumber += 1;
      const line = columns.map((column) => csvField(formatCell(column, row[column.key], rowNumber))).join(",");
      stream.write(line + "\r\n");
    },
    end() {
      if (!ended) {
        ended = true;
        stream.end();
      }
      return stream;
    },
    drained() {
      return stream.writableNeedDrain ? new Promise((resolve) => stream.once("drain", () => resolve())) : Promise.resolve();
    },
  };
}
