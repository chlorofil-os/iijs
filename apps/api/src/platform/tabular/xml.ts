/**
 * AP-17 tabular, a small XML tokenizer for the parts of an XLSX workbook (SpreadsheetML).
 * Elements, attributes, text, CDATA and the five named and numeric character references; comments
 * and processing instructions are skipped; a DOCTYPE is refused, so no entity is ever defined or
 * expanded. Element names lose their namespace prefix (`x:row` is `row`); attributes keep theirs.
 */

export type XmlEvent =
  | { kind: "open"; name: string; attributes: Record<string, string>; selfClosing: boolean }
  | { kind: "close"; name: string }
  | { kind: "text"; text: string };

export class XmlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XmlError";
  }
}

const NAMED: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&([^;&\s]{1,10});/g, (whole, name: string) => {
    const named = NAMED[name];
    if (named !== undefined) return named;
    const code = name.startsWith("#x") || name.startsWith("#X") ? Number.parseInt(name.slice(2), 16) : name.startsWith("#") ? Number.parseInt(name.slice(1), 10) : Number.NaN;
    if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) throw new XmlError(`unknown character reference ${whole}`);
    return String.fromCodePoint(code);
  });
}

const localName = (name: string): string => name.slice(name.indexOf(":") + 1);
const ATTRIBUTE = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** The end of an open tag: the first `>` outside a quoted attribute value. */
function tagEnd(source: string, from: number): number {
  let quote = "";
  for (let index = from; index < source.length; index += 1) {
    const char = source[index];
    if (quote !== "") {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === ">") return index;
  }
  throw new XmlError("unterminated tag");
}

function skipTo(source: string, from: number, marker: string): number {
  const at = source.indexOf(marker, from);
  if (at < 0) throw new XmlError(`missing ${marker}`);
  return at;
}

/** The events of one XML document; a self-closing element yields its open and its close. */
export function* xmlEvents(source: string): Generator<XmlEvent> {
  let index = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (index < source.length) {
    const lt = source.indexOf("<", index);
    if (lt < 0) {
      const tail = source.slice(index);
      if (tail.trim() !== "") yield { kind: "text", text: decodeEntities(tail) };
      return;
    }
    if (lt > index) yield { kind: "text", text: decodeEntities(source.slice(index, lt)) };
    if (source.startsWith("<!--", lt)) {
      index = skipTo(source, lt + 4, "-->") + 3;
    } else if (source.startsWith("<![CDATA[", lt)) {
      const end = skipTo(source, lt + 9, "]]>");
      yield { kind: "text", text: source.slice(lt + 9, end) };
      index = end + 3;
    } else if (source.startsWith("<?", lt)) {
      index = skipTo(source, lt + 2, "?>") + 2;
    } else if (source.startsWith("<!", lt)) {
      throw new XmlError("a document type declaration is not accepted");
    } else if (source[lt + 1] === "/") {
      const end = skipTo(source, lt + 2, ">");
      yield { kind: "close", name: localName(source.slice(lt + 2, end).trim()) };
      index = end + 1;
    } else {
      const end = tagEnd(source, lt + 1);
      let body = source.slice(lt + 1, end);
      const selfClosing = body.endsWith("/");
      if (selfClosing) body = body.slice(0, -1);
      const nameMatch = /^[^\s/>]+/.exec(body);
      if (nameMatch === null) throw new XmlError("element without a name");
      const attributes: Record<string, string> = {};
      ATTRIBUTE.lastIndex = nameMatch[0].length;
      for (let match = ATTRIBUTE.exec(body); match !== null; match = ATTRIBUTE.exec(body)) {
        attributes[match[1]!] = decodeEntities(match[2] ?? match[3] ?? "");
      }
      const name = localName(nameMatch[0]);
      yield { kind: "open", name, attributes, selfClosing };
      if (selfClosing) yield { kind: "close", name };
      index = end + 1;
    }
  }
}

/** The value of the attribute whose local name is `name`, whatever its prefix (`r:id`). */
export function attribute(attributes: Record<string, string>, name: string): string | undefined {
  if (attributes[name] !== undefined) return attributes[name];
  for (const [key, value] of Object.entries(attributes)) if (localName(key) === name && key.includes(":")) return value;
  return undefined;
}

/** Text for an element or attribute value: `&`, `<`, `>` and `"` escaped. */
export function escapeXml(text: string): string {
  return text.replace(/[&<>"]/g, (char) => (char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : "&quot;"));
}
