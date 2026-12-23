// AP-14 pdf, the embedded font (specs/16 "## AP-14", behaviour 3): a subset containing `₹` and
// the scripts of the active locales, target < 80 KB per page. The page has no network access, so
// the font is inlined as a data URL.
//
// The font file is a build asset: `PDF_FONT_FILES` below names the WOFF2 subsets this directory
// is expected to hold next to the built module. None is committed yet (confirm: the font family
// and its licence, e.g. Noto Sans with the Indian Rupee Sign, subset per active locale). Until
// one is present the system sans-serif of the Chromium image is used and a warning is logged
// once: the rupee glyph then depends on the image's fonts.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { logger } from "../../observability/index.js";

/** Font family name used by the templates. */
export const PDF_FONT_FAMILY = "CalcPdf";

/** Subset file per weight, relative to this directory. (confirm) */
const PDF_FONT_FILES: readonly { weight: 400 | 700; file: string }[] = [
  { weight: 400, file: "calc-pdf-regular.woff2" },
  { weight: 700, file: "calc-pdf-bold.woff2" },
];

let cached: string | undefined;

/** The `@font-face` rules of the embedded subset, or "" when no font file is present. */
export function fontFaceCss(): string {
  if (cached !== undefined) return cached;
  const rules: string[] = [];
  for (const { weight, file } of PDF_FONT_FILES) {
    const url = new URL(`./${file}`, import.meta.url);
    const path = fileURLToPath(url);
    if (!existsSync(path)) continue;
    const data = readFileSync(path).toString("base64");
    rules.push(`@font-face{font-family:"${PDF_FONT_FAMILY}";font-weight:${String(weight)};font-style:normal;src:url(data:font/woff2;base64,${data}) format("woff2");}`);
  }
  if (rules.length === 0) logger.warn("pdf: no embedded font subset found; the system sans-serif is used (confirm)");
  cached = rules.join("\n");
  return cached;
}

/** The CSS font stack of the templates. */
export const PDF_FONT_STACK = `"${PDF_FONT_FAMILY}", "Noto Sans", "DejaVu Sans", sans-serif`;
