// AP-17 tabular, shared types and cell rules (specs/16 "## AP-17").

export type TabularFormat = "csv" | "xlsx";

/** One data row as read: every cell a string, keyed by its header. Row numbers are 1-based file rows (the header is row 1). */
export interface TabularRow {
  rowNumber: number;
  cells: Record<string, string>;
}

/**
 * One output column. `kind` decides how a cell is written:
 * - `text` (default): as given, formula-escaped;
 * - `money`: a decimal string written with exactly 2 decimals (`*_amount`);
 * - `percent`: a decimal string written with exactly 3 decimals (`*_percent`);
 * - `integer`: a whole number string;
 * - `date`: an ISO date `YYYY-MM-DD`.
 * Money and percentages are never parsed into floats here: the string is checked and padded.
 */
export interface ColumnDef {
  key: string;
  header: string;
  kind?: "text" | "money" | "percent" | "integer" | "date";
}

/** A malformed input or output row (problem `validation_failed` with the row number). */
export class TabularFormatError extends Error {
  /** 1-based file row; 0 when the error concerns the file as a whole. */
  readonly rowNumber: number;

  constructor(rowNumber: number, message: string, options?: { cause?: unknown }) {
    super(rowNumber === 0 ? message : `row ${rowNumber}: ${message}`, options);
    this.name = "TabularFormatError";
    this.rowNumber = rowNumber;
  }
}

/** Every row holds one value per header, so a wide header multiplies the memory of all rows. */
const MAX_HEADERS = 200;

/** Header row checks shared by both readers: non-empty, unique names after trimming. */
export function checkHeaders(raw: readonly string[]): string[] {
  const headers = raw.map((name) => name.trim());
  // Trailing empty header cells (a sheet formatted wider than its data) are dropped.
  while (headers.length > 0 && headers.at(-1) === "") headers.pop();
  if (headers.length === 0) throw new TabularFormatError(1, "the header row is empty");
  if (headers.length > MAX_HEADERS) throw new TabularFormatError(1, `more than ${MAX_HEADERS} columns`);
  const seen = new Set<string>();
  for (const [index, name] of headers.entries()) {
    if (name === "") throw new TabularFormatError(1, `header of column ${index + 1} is empty`);
    if (seen.has(name)) throw new TabularFormatError(1, `header "${name}" appears twice`);
    seen.add(name);
  }
  return headers;
}

/** Maps the cells of one data row onto the headers; cells beyond the headers must be empty. */
export function toCells(headers: readonly string[], values: readonly string[], rowNumber: number): Record<string, string> {
  for (let index = headers.length; index < values.length; index += 1) {
    if (values[index] !== "") throw new TabularFormatError(rowNumber, `value in column ${index + 1}, which has no header`);
  }
  const cells: Record<string, string> = {};
  for (const [index, header] of headers.entries()) cells[header] = values[index] ?? "";
  return cells;
}

// Formula injection (behaviour 3): a text cell starting with one of these is prefixed with an
// apostrophe. Tab and carriage return are included as OWASP lists them. (confirm: the prefix)
const FORMULA_START = /^[=+\-@\t\r]/;

export function escapeFormula(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value;
}

const DECIMAL = /^(-?)([0-9]+)(?:\.([0-9]+))?$/;

/** A decimal string with exactly `places` decimals; refuses a value that would need rounding. */
function fixedDecimal(value: string, places: number, rowNumber: number, key: string): string {
  const match = DECIMAL.exec(value.trim());
  if (match === null) throw new TabularFormatError(rowNumber, `column ${key}: not a decimal number`);
  const [, sign, whole, fraction = ""] = match;
  if (fraction.length > places && !/^0*$/.test(fraction.slice(places))) {
    throw new TabularFormatError(rowNumber, `column ${key}: more than ${places} decimals`);
  }
  const digits = fraction.slice(0, places).padEnd(places, "0");
  const normalisedWhole = whole!.replace(/^0+(?=[0-9])/, "");
  const isZero = /^0*$/.test(normalisedWhole + digits);
  return `${isZero ? "" : sign}${normalisedWhole}.${digits}`;
}

/** The text of one output cell per its column kind; an empty or absent value stays empty. */
export function formatCell(column: ColumnDef, value: string | undefined, rowNumber: number): string {
  if (value === undefined || value === "") return "";
  switch (column.kind ?? "text") {
    case "money":
      return fixedDecimal(value, 2, rowNumber, column.key);
    case "percent":
      return fixedDecimal(value, 3, rowNumber, column.key);
    case "integer":
      if (!/^-?[0-9]+$/.test(value.trim())) throw new TabularFormatError(rowNumber, `column ${column.key}: not a whole number`);
      return value.trim();
    case "date":
      if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) throw new TabularFormatError(rowNumber, `column ${column.key}: not a YYYY-MM-DD date`);
      return value;
    case "text":
      return escapeFormula(value);
  }
}

export function checkColumns(columns: readonly ColumnDef[]): void {
  if (columns.length === 0) throw new TabularFormatError(0, "no columns");
  const keys = new Set<string>();
  for (const column of columns) {
    if (keys.has(column.key)) throw new TabularFormatError(0, `column key ${column.key} appears twice`);
    keys.add(column.key);
  }
}

/**
 * What writeRows returns. `stream` is readable at once and should be piped before pushing, so
 * rows flow out as they are pushed (no whole-file buffering, behaviour 1); `end()` returns the
 * same stream. `drained()` resolves when the stream wants more, for callers that push many rows.
 * (confirm: `stream` and `drained` are additions to the LLD's `{ push, end }`)
 */
export interface RowWriter {
  push(row: Record<string, string>): void;
  end(): import("node:stream").Readable;
  readonly stream: import("node:stream").Readable;
  drained(): Promise<void>;
}
