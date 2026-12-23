// AP-17 tabular, XLSX reading and writing with the streaming reader and writer of exceljs
// (specs/16 "## AP-17"). Reads the first worksheet only; writes one worksheet.
//
// Dependency: exceljs, the one maintained library with a streaming XLSX reader and writer under
// a permissive licence (MIT); behaviour 1 rules out whole-workbook libraries. (confirm, behaviour
// 4 and doc 13 §7)
import ExcelJS from "exceljs";
import type { CellValue, Row } from "exceljs";
import { PassThrough, Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { checkArchive } from "./archive.js";
import { checkColumns, checkHeaders, escapeFormula, formatCell, TabularFormatError, toCells } from "./types.js";
import type { ColumnDef, RowWriter, TabularRow } from "./types.js";

/**
 * The text of a cell (behaviour 2: every cell is read as a string). A number becomes its
 * shortest round-trip text; whether it lost precision in the source is the caller's validation.
 * A date becomes `YYYY-MM-DD` at midnight UTC, else its ISO instant. A formula yields its cached
 * result; an error cell yields its code (`#N/A`), which no caller schema accepts.
 */
function cellText(value: CellValue, rowNumber: number): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new TabularFormatError(rowNumber, "invalid date cell");
    const iso = value.toISOString();
    return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
  }
  if ("richText" in value) return value.richText.map((part) => part.text).join("");
  if ("error" in value) return String(value.error);
  if ("formula" in value || "sharedFormula" in value) {
    const result = (value as { result?: unknown }).result;
    if (result !== null && typeof result === "object" && "error" in result) return String((result as { error: unknown }).error);
    return cellText(result as CellValue, rowNumber);
  }
  if ("hyperlink" in value) {
    const text = (value as { text?: unknown }).text;
    return cellText(text as CellValue, rowNumber);
  }
  throw new TabularFormatError(rowNumber, "unsupported cell type");
}

function rowTexts(row: Row): string[] {
  const values = row.values as CellValue[] | Record<string, CellValue>;
  const list = Array.isArray(values) ? values : Object.values(values);
  // exceljs row values are 1-based: index 0 is always empty.
  const texts: string[] = [];
  for (let index = 1; index < list.length; index += 1) texts.push(cellText(list[index], row.number));
  return texts;
}

export async function* readXlsx(input: Readable): AsyncGenerator<TabularRow> {
  const file = await buffer(input);
  await checkArchive(file);
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([file]), {
    worksheets: "emit",
    sharedStrings: "cache",
    styles: "cache", // needed to tell date cells from numbers
    hyperlinks: "ignore",
    entries: "ignore",
  });
  let headers: string[] | undefined;
  try {
    for await (const worksheet of reader) {
      for await (const row of worksheet) {
        const texts = rowTexts(row);
        if (headers === undefined) {
          if (texts.every((text) => text === "")) continue;
          headers = checkHeaders(texts);
          continue;
        }
        if (texts.every((text) => text === "")) continue;
        yield { rowNumber: row.number, cells: toCells(headers, texts, row.number) };
      }
      break; // first worksheet only
    }
  } catch (error) {
    if (error instanceof TabularFormatError) throw error;
    throw new TabularFormatError(0, "not a readable XLSX workbook", { cause: error });
  } finally {
    input.destroy();
  }
  if (headers === undefined) throw new TabularFormatError(0, "the workbook has no header row");
}

const NUMBER_FORMAT: Partial<Record<NonNullable<ColumnDef["kind"]>, string>> = {
  money: "0.00",
  percent: "0.000",
  integer: "0",
  date: "yyyy-mm-dd",
};

/**
 * The cell value of one output column. Money and percentages are checked and padded as decimal
 * strings first (formatCell), then written as numbers with a fixed-decimal format, so the sheet
 * can sum them; the 2 and 3 decimal values of decimal(12,2) and decimal(7,3) are shown exactly.
 * (confirm: number cells rather than text for money)
 */
function xlsxCell(column: ColumnDef, value: string | undefined, rowNumber: number): string | number | Date | null {
  const text = formatCell(column, value, rowNumber);
  if (text === "") return null;
  switch (column.kind ?? "text") {
    case "money":
    case "percent":
    case "integer": {
      const number = Number(text);
      // Beyond 15 significant digits a double changes the value: write the exact text instead.
      return Number.isSafeInteger(Math.trunc(number)) && text.replace(/[-.]/g, "").replace(/^0+/, "").length <= 15 ? number : text;
    }
    case "date":
      return new Date(`${text}T00:00:00.000Z`);
    case "text":
      return text;
  }
}

export function writeXlsx(columns: readonly ColumnDef[]): RowWriter {
  checkColumns(columns);
  const stream = new PassThrough();
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream, useStyles: true, useSharedStrings: false });
  const sheet = workbook.addWorksheet("Sheet1");
  sheet.columns = columns.map((column) => {
    const numFmt = NUMBER_FORMAT[column.kind ?? "text"];
    return {
      key: column.key,
      width: Math.min(60, Math.max(10, column.header.length + 2)),
      ...(numFmt === undefined ? {} : { style: { numFmt } }),
    };
  });
  sheet.addRow(columns.map((column) => escapeFormula(column.header))).commit();
  let rowNumber = 1;
  let ended = false;
  return {
    stream,
    push(row) {
      if (ended) throw new TabularFormatError(rowNumber + 1, "row pushed after end");
      rowNumber += 1;
      sheet.addRow(columns.map((column) => xlsxCell(column, row[column.key], rowNumber))).commit();
    },
    end() {
      if (!ended) {
        ended = true;
        sheet.commit();
        // The writer ends `stream` itself once the archive is complete.
        workbook.commit().catch((error: unknown) => stream.destroy(error instanceof Error ? error : new Error(String(error))));
      }
      return stream;
    },
    drained() {
      return stream.writableNeedDrain ? new Promise((resolve) => stream.once("drain", () => resolve())) : Promise.resolve();
    },
  };
}
