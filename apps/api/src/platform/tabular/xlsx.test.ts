/** AP-17: the XLSX codec on node:zlib (round trip, cell kinds, workbooks other writers produce). */
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { describe, expect, it } from "vitest";
import { readRows, tableFile, writeRows } from "./index.js";
import type { ColumnDef } from "./index.js";
import { xmlEvents } from "./xml.js";
import { readPart, ZipWriter, zipParts } from "./zip.js";

const read = async (file: Buffer) => {
  const rows = [];
  for await (const row of readRows(Readable.from([file]), "xlsx")) rows.push(row);
  return rows;
};

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** A workbook from its parts, the way another writer would lay it out. */
async function workbook(sheet: string, extra: { strings?: string; styles?: string; workbookPr?: string } = {}): Promise<Buffer> {
  const zip = new ZipWriter();
  const bytes = buffer(zip.stream);
  zip.addPart("_rels/.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="${REL}/officeDocument" Target="/xl/workbook.xml"/></Relationships>`);
  zip.addPart("xl/workbook.xml", `<x:workbook xmlns:x="${MAIN}" xmlns:r="${REL}">${extra.workbookPr ?? ""}<x:sheets><x:sheet name="Data" sheetId="7" r:id="s7"/><x:sheet name="Other" sheetId="8" r:id="s8"/></x:sheets></x:workbook>`);
  zip.addPart(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="s8" Type="${REL}/worksheet" Target="worksheets/other.xml"/><Relationship Id="s7" Type="${REL}/worksheet" Target="./worksheets/data.xml"/><Relationship Id="t" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="y" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
  );
  zip.addPart("xl/worksheets/other.xml", `<worksheet xmlns="${MAIN}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>not this sheet</t></is></c></row></sheetData></worksheet>`);
  zip.addPart("xl/worksheets/data.xml", `<?xml version="1.0"?><worksheet xmlns="${MAIN}"><sheetData>${sheet}</sheetData></worksheet>`);
  if (extra.strings !== undefined) zip.addPart("xl/sharedStrings.xml", `<sst xmlns="${MAIN}">${extra.strings}</sst>`);
  if (extra.styles !== undefined) zip.addPart("xl/styles.xml", `<styleSheet xmlns="${MAIN}">${extra.styles}</styleSheet>`);
  zip.finish();
  return bytes;
}

const STYLES = `<numFmts count="1"><numFmt numFmtId="170" formatCode="dd/mm/yyyy;@"/><numFmt numFmtId="171" formatCode="&quot;Rs&quot; #,##0.00"/></numFmts><cellStyleXfs count="1"><xf numFmtId="14"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/><xf numFmtId="171"/></cellXfs>`;

describe("the XLSX codec", () => {
  it("round-trips every column kind and keeps decimal strings unchanged", async () => {
    const columns: ColumnDef[] = [
      { key: "name", header: "Name" },
      { key: "premium", header: "premium_amount", kind: "money" },
      { key: "rate", header: "rate_percent", kind: "percent" },
      { key: "count", header: "Count", kind: "integer" },
      { key: "from", header: "From", kind: "date" },
    ];
    const rows = [
      { name: "Asha & <Co> \"quoted\"", premium: "1234.5", rate: "18", count: "3", from: "2026-04-01" },
      { name: "", premium: "-0.10", rate: "0.125", count: "-7", from: "" },
      { name: "line\nbreak\ttab", premium: "1234567890123456.78", rate: "", count: "", from: "1900-03-01" },
    ];
    const { bytes } = await tableFile("xlsx", columns, rows);
    expect((await read(bytes)).map((row) => [row.rowNumber, row.cells])).toEqual([
      [2, { Name: 'Asha & <Co> "quoted"', premium_amount: "1234.5", rate_percent: "18", Count: "3", From: "2026-04-01" }],
      [3, { Name: "", premium_amount: "-0.1", rate_percent: "0.125", Count: "-7", From: "" }],
      // Beyond 15 significant digits money is written as its exact text, not a rounded double.
      [4, { Name: "line\nbreak\ttab", premium_amount: "1234567890123456.78", rate_percent: "", Count: "", From: "1900-03-01" }],
    ]);
  });

  it("writes money as 2-decimal and percentages as 3-decimal number cells", async () => {
    const { bytes } = await tableFile("xlsx", [{ key: "m", header: "m", kind: "money" }, { key: "p", header: "p", kind: "percent" }], [{ m: "12.5", p: "7" }]);
    const parts = zipParts(bytes);
    const sheet = readPart(bytes, parts, "xl/worksheets/sheet1.xml")!.toString("utf8");
    expect(sheet).toContain('<c r="A2" s="1"><v>12.5</v></c><c r="B2" s="2"><v>7</v></c>');
    const styles = readPart(bytes, parts, "xl/styles.xml")!.toString("utf8");
    expect(styles).toContain('formatCode="0.00"');
    expect(styles).toContain('formatCode="0.000"');
  });

  it("escapes formula starts in headers and text cells (behaviour 3)", async () => {
    const { bytes } = await tableFile("xlsx", [{ key: "a", header: "=SUM(A1)" }], [{ a: "=cmd|' /C calc'!A0" }, { a: "+1" }, { a: "-2" }, { a: "@x" }]);
    const rows = await read(bytes);
    expect(Object.keys(rows[0]!.cells)).toEqual(["'=SUM(A1)"]);
    expect(rows.map((row) => row.cells["'=SUM(A1)"])).toEqual(["'=cmd|' /C calc'!A0", "'+1", "'-2", "'@x"]);
  });

  it("keeps characters XML cannot hold and literal escape sequences", async () => {
    const { bytes } = await tableFile("xlsx", [{ key: "a", header: "A" }], [{ a: "bell\u0007 and _x0041_ stay" }]);
    expect((await read(bytes))[0]!.cells).toEqual({ A: "bell\u0007 and _x0041_ stay" });
  });

  it("streams rows out as they are pushed (behaviour 1)", async () => {
    const writer = writeRows("xlsx", [{ key: "a", header: "A" }]);
    const chunks: Buffer[] = [];
    writer.stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    const headerBytes = () => chunks.reduce((total, chunk) => total + chunk.length, 0);
    await new Promise((resolve) => setTimeout(resolve, 20)); // the fixed parts and the header row flow out first
    const before = headerBytes();
    const value = (index: number) => `row ${String(index)} ${randomBytes(24).toString("hex")}`;
    const values: string[] = [];
    for (let index = 0; index < 20_000; index += 1) {
      values.push(value(index));
      writer.push({ a: values[index]! });
    }
    // Deflated rows reach the stream before end(): nothing waits for the whole sheet.
    // Waits on the stream itself, not a wall clock: a busy machine deflates slower, and the test's own limit bounds the wait.
    await new Promise<void>((resolve) => {
      const reached = () => {
        if (headerBytes() <= before + 100_000) return;
        writer.stream.off("data", reached);
        resolve();
      };
      writer.stream.on("data", reached);
      reached();
    });
    expect(headerBytes()).toBeGreaterThan(before + 100_000);
    writer.end();
    await new Promise((resolve) => writer.stream.on("end", resolve));
    const rows = await read(Buffer.concat(chunks));
    expect(rows).toHaveLength(20_000);
    expect(rows.at(-1)).toEqual({ rowNumber: 20_001, cells: { A: values[19_999] } });
  });

  it("reads the first sheet of another writer's workbook: shared and rich text, dates, booleans, errors", async () => {
    const file = await workbook(
      `<row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" t="s"><v>1</v></c><c r="C2" t="s"><v>5</v></c><c r="D2" t="s"><v>2</v></c></row>` +
        `<row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3" s="1"><v>46113</v></c><c r="C3" s="2"><v>46113.5</v></c><c r="D3" s="3"><v>1499.25</v></c></row>` +
        `<row r="5"><c r="B5" t="b"><v>1</v></c><c r="A5" t="e"><v>#N/A</v></c><c r="C5" t="str"><f>A1&amp;"x"</f><v>computed</v></c><c r="D5" t="inlineStr"><is><r><t>in</t></r><r><t xml:space="preserve">line</t></r></is></c></row>` +
        `<row><c t="s"><v>4</v></c><c/><c><v>007</v></c></row>`,
      {
        strings: `<si><t>Name</t></si><si><r><t>Fr</t></r><r><rPr><b/></rPr><t>om</t></r><rPh><t>ignored</t></rPh></si><si><t>Note</t></si><si><t>Asha</t></si><si><t>Ravi</t></si><si><t>At</t></si>`,
        styles: STYLES,
      },
    );
    expect((await read(file)).map((row) => [row.rowNumber, row.cells])).toEqual([
      // A built-in date format, a custom one (dd/mm/yyyy) and a currency format that is no date.
      [3, { Name: "Asha", From: "2026-04-01", At: "2026-04-01T12:00:00.000Z", Note: "1499.25" }],
      [5, { Name: "#N/A", From: "TRUE", At: "computed", Note: "inline" }],
      // A row and cells without references follow the previous ones.
      [6, { Name: "Ravi", From: "", At: "7", Note: "" }],
    ]);
  });

  it("reads dates of the 1904 date system", async () => {
    const file = await workbook(`<row r="1"><c r="A1" t="inlineStr"><is><t>d</t></is></c></row><row r="2"><c r="A2" s="1"><v>0</v></c></row>`, { styles: STYLES, workbookPr: '<x:workbookPr date1904="1"/>' });
    expect((await read(file))[0]!.cells).toEqual({ d: "1904-01-01" });
  });

  it("refuses a document type declaration and a cell beyond column XFD", async () => {
    expect(() => [...xmlEvents('<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>')]).toThrow("document type");
    const doctype = await workbook(`<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row>`.replace("<row", "<!DOCTYPE z><row"));
    await expect(read(doctype)).rejects.toThrow("not a readable XLSX workbook");
    const wide = await workbook(`<row r="1"><c r="XFE1" t="inlineStr"><is><t>a</t></is></c></row>`);
    await expect(read(wide)).rejects.toThrow("unreadable reference");
  });

  it("refuses a cell that names a missing shared text, and what is no workbook", async () => {
    const file = await workbook(`<row r="1"><c r="A1" t="s"><v>9</v></c></row>`, { strings: "<si><t>only</t></si>" });
    await expect(read(file)).rejects.toThrow("shared text");
    await expect(read(Buffer.from("name\nx\n"))).rejects.toThrow("not a readable XLSX workbook");
  });
});
