// AP-14 pdf, the page frame every template shares: A4 portrait, the embedded font, print CSS, no
// script and no external resource (behaviour 2: the page has no network access).
//
// The LLD names the templates `*.tsx`. apps/api has no React; the templates are typed functions
// returning escaped HTML instead, with the same inputs and output. (confirm)
import { PDF_FONT_STACK, fontFaceCss } from "../fonts/index.js";
import { escapeHtml } from "../format.js";

const BASE_CSS = `
@page { size: A4 portrait; margin: 14mm 12mm 16mm 12mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font-family: ${PDF_FONT_STACK}; font-size: 9.5pt; color: #1a1a1a; line-height: 1.35; }
h1 { font-size: 15pt; margin: 0 0 2mm 0; }
h2 { font-size: 11pt; margin: 5mm 0 2mm 0; }
p { margin: 0 0 1.5mm 0; }
.muted { color: #555; }
.small { font-size: 8pt; }
.header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 0.6pt solid #999; padding-bottom: 3mm; margin-bottom: 3mm; }
.meta td { padding: 0.5mm 3mm 0.5mm 0; vertical-align: top; }
table.lines { width: 100%; border-collapse: collapse; margin-top: 1mm; }
table.lines th, table.lines td { padding: 1.2mm 1.5mm; border-bottom: 0.4pt solid #ddd; text-align: left; vertical-align: top; }
table.lines th { background: #f2f2f2; font-weight: 700; }
table.lines td.num, table.lines th.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
tr.section td { font-weight: 700; background: #fafafa; }
tr.total td { font-weight: 700; border-top: 0.8pt solid #333; border-bottom: none; }
tr.grand td { font-weight: 700; font-size: 11pt; border-top: 1pt solid #000; }
.footer { margin-top: 6mm; border-top: 0.4pt solid #ccc; padding-top: 2mm; }
.insured { margin-bottom: 2mm; }
.logo { display: block; max-width: 45mm; max-height: 16mm; margin-bottom: 2mm; }
.verify { display: flex; align-items: center; gap: 3mm; margin-top: 2mm; }
.verify svg { width: 26mm; height: 26mm; }
.avoid-break { break-inside: avoid; }
`;

export interface PageOptions {
  title: string;
  /** BCP 47 tag of the document language. */
  locale: string;
  body: string;
}

/** A complete HTML document. `body` must already be escaped by the template. */
export function page(options: PageOptions): string {
  return [
    "<!doctype html>",
    `<html lang="${escapeHtml(options.locale)}">`,
    "<head>",
    '<meta charset="utf-8">',
    // No script, no remote resource: a CSP keeps a template mistake from reaching the network.
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">`,
    `<title>${escapeHtml(options.title)}</title>`,
    `<style>${fontFaceCss()}${BASE_CSS}</style>`,
    "</head>",
    `<body>${options.body}</body>`,
    "</html>",
  ].join("\n");
}

/** Shorthand: escape a value for HTML text. */
export const e = escapeHtml;
