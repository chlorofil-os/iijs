/** AP-14 pdf: a QR code as inline SVG, drawn from the module matrix so the page loads nothing. */
import QRCode from "qrcode";

/** Light modules around the code, as the standard asks. */
const QUIET_ZONE = 4;

/** The QR code of `text`, error correction level M, sized by the page's CSS. */
export function qrSvg(text: string): string {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: "M" });
  const side = modules.size + QUIET_ZONE * 2;
  const cells: string[] = [];
  for (let row = 0; row < modules.size; row += 1) {
    for (let column = 0; column < modules.size; column += 1) {
      if (modules.get(row, column)) cells.push(`M${String(column + QUIET_ZONE)} ${String(row + QUIET_ZONE)}h1v1h-1z`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(side)} ${String(side)}" shape-rendering="crispEdges" role="img" aria-label="QR code"><path fill="#000" d="${cells.join("")}"/></svg>`;
}
