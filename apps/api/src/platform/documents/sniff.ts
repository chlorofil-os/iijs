// AP-10 documents, content sniffing (specs/16 "## AP-10", behaviour 2): the media type of an
// upload is decided from its first bytes against the allow-list PDF / JPEG / PNG. The type the
// client sent is ignored.

export type AllowedMediaType = "application/pdf" | "image/jpeg" | "image/png";

const SIGNATURES: readonly { mediaType: AllowedMediaType; bytes: readonly number[]; extension: string }[] = [
  // "%PDF-"
  { mediaType: "application/pdf", bytes: [0x25, 0x50, 0x44, 0x46, 0x2d], extension: "pdf" },
  // JPEG SOI + the first marker byte
  { mediaType: "image/jpeg", bytes: [0xff, 0xd8, 0xff], extension: "jpg" },
  // PNG signature
  { mediaType: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], extension: "png" },
];

/** The allowed media type of the content, or undefined when it is none of them. */
export function sniffMediaType(bytes: Uint8Array): AllowedMediaType | undefined {
  for (const signature of SIGNATURES) {
    if (bytes.length < signature.bytes.length) continue;
    if (signature.bytes.every((value, index) => bytes[index] === value)) return signature.mediaType;
  }
  return undefined;
}

/** The file extension of an allowed media type, for download names. */
export function extensionOf(mediaType: string): string {
  return SIGNATURES.find((signature) => signature.mediaType === mediaType)?.extension ?? "bin";
}
