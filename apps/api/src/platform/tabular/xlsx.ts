// AP-17 tabular, XLSX reading and writing (specs/16 "## AP-17"). Reads the first worksheet only;
// writes one worksheet.
//
// No XLSX library: the workbook is a zip of SpreadsheetML parts, handled on node:zlib (zip.ts)
// with a small XML tokenizer (xml.ts). Reading parses the parts of an upload that checkArchive
// has measured; writing streams the worksheet part as rows are pushed (behaviour 1). Doc 13 §7
// asks a justification for every runtime dependency; this unit needs none. (confirm, behaviour 4)
import type { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { checkArchive } from "./archive.js";
import { checkColumns, checkHeaders, escapeFormula, formatCell, TabularFormatError, toCells } from "./types.js";
import type { ColumnDef, RowWriter, TabularRow } from "./types.js";
import { attribute, escapeXml, xmlEvents } from "./xml.js";
import { readPart, ZipWriter, zipParts } from "./zip.js";

const RELATIONSHIP = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const PACKAGE_RELATIONSHIPS = "http://schemas.openxmlformats.org/package/2006/relationships";
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// ---- shared cell text rules ----------------------------------------------------------------

/** OOXML escapes a character XML cannot hold as `_xHHHH_`, and a literal `_xHHHH_` as `_x005F_xHHHH_`. */
const decodeEscapes = (text: string): string => text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));

function encodeText(text: string): string {
  const escaped = text
    .replace(/_x[0-9A-Fa-f]{4}_/g, (match) => `_x005F${match}`)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, (char) => `_x${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}_`);
  return escapeXml(escaped);
}

/** Spreadsheet day 0 is 1899-12-30 (the 1900 date system); 1904 workbooks start 1462 days later. */
const EPOCH_OFFSET_DAYS = 25569;
const DAY_MS = 86_400_000;

function serialDate(serial: number, date1904: boolean, rowNumber: number): string {
  const ms = Math.round((serial + (date1904 ? 1462 : 0) - EPOCH_OFFSET_DAYS) * DAY_MS);
  const date = new Date(ms);
  if (!Number.isFinite(serial) || Number.isNaN(date.getTime())) throw new TabularFormatError(rowNumber, "invalid date cell");
  const iso = date.toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
}

function isoDate(text: string, rowNumber: number): string {
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) throw new TabularFormatError(rowNumber, "invalid date cell");
  const iso = date.toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
}

/** Built-in number formats that show a date or a time (ECMA-376 §18.8.30, with the locale ids). */
const BUILT_IN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

/** A format code shows a date when a date or time token remains outside quotes, escapes and brackets. */
function isDateFormatCode(code: string): boolean {
  const bare = code.replace(/"[^"]*"/g, "").replace(/\\./g, "").replace(/\[[^\]]*\]/g, "");
  return /[dmyhs]/i.test(bare.split(";")[0] ?? "");
}

// ---- reading ---------------------------------------------------------------------------------

type Parts = ReturnType<typeof zipParts>;

function partText(file: Buffer, parts: Parts, name: string): string | undefined {
  return readPart(file, parts, name)?.toString("utf8");
}

/** The directory of a part name (`xl/workbook.xml` → `xl/`). */
const directoryOf = (name: string): string => name.slice(0, name.lastIndexOf("/") + 1);

/** A relationship target resolved against the folder of the part that names it. */
function resolveTarget(base: string, target: string): string {
  const segments = (target.startsWith("/") ? target.slice(1) : base + target).split("/");
  const resolved: string[] = [];
  for (const segment of segments) {
    if (segment === "..") resolved.pop();
    else if (segment !== "." && segment !== "") resolved.push(segment);
  }
  return resolved.join("/");
}

/** Relationships of a part: id → { type, target } (targets resolved). */
function relationships(file: Buffer, parts: Parts, part: string): Map<string, { type: string; target: string }> {
  const base = directoryOf(part);
  const name = `${base}_rels/${part.slice(base.length)}.rels`;
  const found = new Map<string, { type: string; target: string }>();
  const text = partText(file, parts, name);
  if (text === undefined) return found;
  for (const event of xmlEvents(text)) {
    if (event.kind !== "open" || event.name !== "Relationship") continue;
    const { Id: id, Type: type, Target: target, TargetMode: mode } = event.attributes;
    if (id === undefined || type === undefined || target === undefined || mode === "External") continue;
    found.set(id, { type, target: resolveTarget(base, target) });
  }
  return found;
}

const byType = (rels: Map<string, { type: string; target: string }>, suffix: string): string | undefined => [...rels.values()].find((rel) => rel.type.endsWith(suffix))?.target;

/** The text of each shared string: the runs of rich text joined, phonetic guides left out. */
function sharedStrings(text: string | undefined): string[] {
  const strings: string[] = [];
  if (text === undefined) return strings;
  let current: string[] | undefined;
  let inText = false;
  let phonetic = 0;
  for (const event of xmlEvents(text)) {
    if (event.kind === "open") {
      if (event.name === "si") current = [];
      else if (event.name === "rPh") phonetic += 1;
      else if (event.name === "t" && !event.selfClosing) inText = true;
    } else if (event.kind === "close") {
      if (event.name === "si") {
        strings.push(decodeEscapes((current ?? []).join("")));
        current = undefined;
      } else if (event.name === "rPh") phonetic -= 1;
      else if (event.name === "t") inText = false;
    } else if (inText && phonetic === 0 && current !== undefined) current.push(event.text);
  }
  return strings;
}

/** For each cell style index, whether its number format shows a date. */
function dateStyles(text: string | undefined): boolean[] {
  const styles: boolean[] = [];
  if (text === undefined) return styles;
  const custom = new Map<number, string>();
  let inCellXfs = false;
  for (const event of xmlEvents(text)) {
    if (event.kind === "open") {
      if (event.name === "numFmt") custom.set(Number(event.attributes.numFmtId), event.attributes.formatCode ?? "");
      else if (event.name === "cellXfs") inCellXfs = true;
      else if (event.name === "xf" && inCellXfs) {
        const id = Number(event.attributes.numFmtId ?? "0");
        const code = custom.get(id);
        styles.push(code === undefined ? BUILT_IN_DATE_FORMATS.has(id) : isDateFormatCode(code));
      }
    } else if (event.kind === "close" && event.name === "cellXfs") inCellXfs = false;
  }
  return styles;
}

/** Columns A to XFD, the most a worksheet holds; a reference beyond is refused before any row grows to it. */
const MAX_COLUMNS = 16384;

/** The zero-based column of a cell reference (`C7` → 2). */
function columnIndex(reference: string): number {
  const letters = /^[A-Za-z]+/.exec(reference)?.[0];
  if (letters === undefined) return -1;
  let index = 0;
  for (const letter of letters.toUpperCase()) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

interface Workbook {
  sheet: string;
  strings: string[];
  dates: boolean[];
  date1904: boolean;
}

function openWorkbook(file: Buffer, parts: Parts): Workbook {
  const workbookPart = byType(relationships(file, parts, ""), "/officeDocument") ?? "xl/workbook.xml";
  const workbookText = partText(file, parts, workbookPart);
  if (workbookText === undefined) throw new TabularFormatError(0, "not a readable XLSX workbook");
  const rels = relationships(file, parts, workbookPart);
  let firstSheet: string | undefined;
  let date1904 = false;
  for (const event of xmlEvents(workbookText)) {
    if (event.kind !== "open") continue;
    if (event.name === "workbookPr") date1904 = ["1", "true"].includes(event.attributes.date1904 ?? "");
    if (event.name === "sheet" && firstSheet === undefined) {
      const id = attribute(event.attributes, "id");
      firstSheet = id === undefined ? undefined : rels.get(id)?.target;
    }
  }
  if (firstSheet === undefined) throw new TabularFormatError(0, "the workbook has no worksheet");
  return {
    sheet: firstSheet,
    strings: sharedStrings(partText(file, parts, byType(rels, "/sharedStrings") ?? "xl/sharedStrings.xml")),
    dates: dateStyles(partText(file, parts, byType(rels, "/styles") ?? "xl/styles.xml")),
    date1904,
  };
}

interface CellState {
  column: number;
  type: string;
  style: number;
  value: string[];
  inline: string[];
}

/**
 * The text of a cell (behaviour 2: every cell is read as a string). A number becomes its
 * shortest round-trip text; whether it lost precision in the source is the caller's validation.
 * A date becomes `YYYY-MM-DD` at midnight UTC, else its ISO instant. A formula yields its cached
 * result; an error cell yields its code (`#N/A`), which no caller schema accepts.
 */
function cellText(cell: CellState, book: Workbook, rowNumber: number): string {
  const value = cell.value.join("");
  switch (cell.type) {
    case "s": {
      const text = book.strings[Number(value)];
      if (value === "" || text === undefined) throw new TabularFormatError(rowNumber, "a cell names a shared text the workbook lacks");
      return text;
    }
    case "inlineStr":
      return decodeEscapes(cell.inline.join(""));
    case "str":
      return decodeEscapes(value);
    case "b":
      return value === "1" || value === "true" ? "TRUE" : "FALSE";
    case "e":
      return value;
    case "d":
      return value === "" ? "" : isoDate(value, rowNumber);
    default: {
      if (value.trim() === "") return "";
      const number = Number(value);
      if (!Number.isFinite(number)) throw new TabularFormatError(rowNumber, "unsupported cell type");
      return book.dates[cell.style] === true ? serialDate(number, book.date1904, rowNumber) : String(number);
    }
  }
}

/** Rows of a worksheet part as cell texts by column, with their 1-based row numbers. */
function* sheetRows(text: string, book: Workbook): Generator<{ number: number; texts: string[] }> {
  let row: { number: number; texts: string[] } | undefined;
  let lastRow = 0;
  let cell: CellState | undefined;
  let nextColumn = 0;
  let target: "value" | "inline" | undefined;
  let phonetic = 0;
  for (const event of xmlEvents(text)) {
    if (event.kind === "open") {
      switch (event.name) {
        case "row": {
          const declared = Number(event.attributes.r);
          lastRow = Number.isInteger(declared) && declared > 0 ? declared : lastRow + 1;
          row = { number: lastRow, texts: [] };
          nextColumn = 0;
          break;
        }
        case "c": {
          const reference = event.attributes.r;
          const column = reference === undefined ? nextColumn : columnIndex(reference);
          if (column < 0 || column >= MAX_COLUMNS) throw new TabularFormatError(lastRow, "a cell has an unreadable reference");
          cell = { column, type: event.attributes.t ?? "n", style: Number(event.attributes.s ?? "0"), value: [], inline: [] };
          nextColumn = column + 1;
          break;
        }
        case "v":
          if (!event.selfClosing) target = "value";
          break;
        case "rPh":
          phonetic += 1;
          break;
        case "t":
          if (cell !== undefined && cell.type === "inlineStr" && !event.selfClosing) target = "inline";
          break;
      }
    } else if (event.kind === "close") {
      switch (event.name) {
        case "v":
        case "t":
          target = undefined;
          break;
        case "rPh":
          phonetic -= 1;
          break;
        case "c":
          if (cell !== undefined && row !== undefined) {
            const textValue = cellText(cell, book, row.number);
            while (row.texts.length < cell.column) row.texts.push("");
            row.texts[cell.column] = textValue;
          }
          cell = undefined;
          break;
        case "row":
          if (row !== undefined) yield row;
          row = undefined;
          break;
      }
    } else if (cell !== undefined && phonetic === 0) {
      if (target === "value") cell.value.push(event.text);
      else if (target === "inline") cell.inline.push(event.text);
    }
  }
}

export async function* readXlsx(input: Readable): AsyncGenerator<TabularRow> {
  let headers: string[] | undefined;
  try {
    const file = await buffer(input);
    await checkArchive(file);
    const parts = zipParts(file);
    const book = openWorkbook(file, parts);
    const sheet = partText(file, parts, book.sheet);
    if (sheet === undefined) throw new TabularFormatError(0, "the workbook has no worksheet");
    for (const row of sheetRows(sheet, book)) {
      const texts = row.texts;
      if (headers === undefined) {
        if (texts.every((text) => text === "")) continue;
        headers = checkHeaders(texts);
        continue;
      }
      if (texts.every((text) => text === "")) continue;
      yield { rowNumber: row.number, cells: toCells(headers, texts, row.number) };
    }
  } catch (error) {
    if (error instanceof TabularFormatError) throw error;
    throw new TabularFormatError(0, "not a readable XLSX workbook", { cause: error });
  } finally {
    input.destroy();
  }
  if (headers === undefined) throw new TabularFormatError(0, "the workbook has no header row");
}

// ---- writing ---------------------------------------------------------------------------------

/**
 * Cell styles of the written workbook (index → number format). Money and percentages are checked
 * and padded as decimal strings first (formatCell), then written as numbers with a fixed-decimal
 * format, so the sheet can sum them; the 2 and 3 decimal values of decimal(12,2) and
 * decimal(7,3) are shown exactly. (confirm: number cells rather than text for money)
 */
const STYLE: Readonly<Record<NonNullable<ColumnDef["kind"]>, number>> = { text: 0, money: 1, percent: 2, integer: 3, date: 4 };

const STYLES_PART = `${XML_DECLARATION}<styleSheet xmlns="${MAIN}"><numFmts count="3"><numFmt numFmtId="164" formatCode="0.00"/><numFmt numFmtId="165" formatCode="0.000"/><numFmt numFmtId="166" formatCode="yyyy-mm-dd"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

const STATIC_PARTS: readonly [string, string][] = [
  [
    "[Content_Types].xml",
    `${XML_DECLARATION}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
  ],
  ["_rels/.rels", `${XML_DECLARATION}<Relationships xmlns="${PACKAGE_RELATIONSHIPS}"><Relationship Id="rId1" Type="${RELATIONSHIP}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
  ["xl/workbook.xml", `${XML_DECLARATION}<workbook xmlns="${MAIN}" xmlns:r="${RELATIONSHIP}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`],
  [
    "xl/_rels/workbook.xml.rels",
    `${XML_DECLARATION}<Relationships xmlns="${PACKAGE_RELATIONSHIPS}"><Relationship Id="rId1" Type="${RELATIONSHIP}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${RELATIONSHIP}/styles" Target="styles.xml"/></Relationships>`,
  ],
  ["xl/styles.xml", STYLES_PART],
];

/** The letters of a zero-based column (2 → `C`, 26 → `AA`). */
function columnLetters(index: number): string {
  let letters = "";
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) letters = String.fromCharCode(65 + ((rest - 1) % 26)) + letters;
  return letters;
}

const textCell = (reference: string, style: number, text: string): string =>
  `<c r="${reference}"${style === 0 ? "" : ` s="${String(style)}"`} t="inlineStr"><is><t xml:space="preserve">${encodeText(text)}</t></is></c>`;

/** The XML of one output cell; an empty value writes no cell. */
function xlsxCell(column: ColumnDef, value: string | undefined, reference: string, rowNumber: number): string {
  const text = formatCell(column, value, rowNumber);
  if (text === "") return "";
  const kind = column.kind ?? "text";
  const style = STYLE[kind];
  switch (kind) {
    case "money":
    case "percent":
    case "integer": {
      // Beyond 15 significant digits a double changes the value: write the exact text instead.
      const exact = text.replace(/[-.]/g, "").replace(/^0+/, "").length <= 15;
      return exact ? `<c r="${reference}" s="${String(style)}"><v>${String(Number(text))}</v></c>` : textCell(reference, style, text);
    }
    case "date":
      return `<c r="${reference}" s="${String(style)}"><v>${String(Date.parse(`${text}T00:00:00.000Z`) / DAY_MS + EPOCH_OFFSET_DAYS)}</v></c>`;
    case "text":
      return textCell(reference, style, text);
  }
}

export function writeXlsx(columns: readonly ColumnDef[]): RowWriter {
  checkColumns(columns);
  const zip = new ZipWriter();
  const stream = zip.stream;
  for (const [name, content] of STATIC_PARTS) zip.addPart(name, content);
  const sheet = zip.openPart("xl/worksheets/sheet1.xml");
  const letters = columns.map((_, index) => columnLetters(index));
  const widths = columns
    .map((column, index) => {
      const style = STYLE[column.kind ?? "text"];
      const width = Math.min(60, Math.max(10, column.header.length + 2));
      return `<col min="${String(index + 1)}" max="${String(index + 1)}" width="${String(width)}" customWidth="1"${style === 0 ? "" : ` style="${String(style)}"`}/>`;
    })
    .join("");
  const header = columns.map((column, index) => textCell(`${letters[index]!}1`, 0, escapeFormula(column.header))).join("");
  sheet.write(`${XML_DECLARATION}<worksheet xmlns="${MAIN}"><cols>${widths}</cols><sheetData><row r="1">${header}</row>`);
  let rowNumber = 1;
  let ended = false;
  return {
    stream,
    push(row) {
      if (ended) throw new TabularFormatError(rowNumber + 1, "row pushed after end");
      const number = rowNumber + 1;
      const cells = columns.map((column, index) => xlsxCell(column, row[column.key], `${letters[index]!}${String(number)}`, number)).join("");
      rowNumber = number;
      sheet.write(`<row r="${String(number)}">${cells}</row>`);
    },
    end() {
      if (!ended) {
        ended = true;
        sheet.write("</sheetData></worksheet>");
        sheet.end().then(
          () => zip.finish(),
          (error: unknown) => stream.destroy(error instanceof Error ? error : new Error(String(error))),
        );
      }
      return stream;
    },
    drained() {
      return stream.writableNeedDrain ? new Promise((resolve) => stream.once("drain", () => resolve())) : Promise.resolve();
    },
  };
}

