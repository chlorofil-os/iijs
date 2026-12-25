// AP-10 documents: the pdfprep sidecar client (doc 20 §4, POL-04) against a local fake sidecar: pages read, the size
// caps, the deadline, refusals and malformed replies. With PDFPREP_ADDRESS set, one more case runs against the real
// sidecar. Every value below is a made-up fixture.
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFPREP_MAX_FILE_BYTES, PdfprepError, createPdfprepClient } from "./index.js";

type Behaviour = (request: IncomingMessage, response: ServerResponse, body: Buffer) => void;
let behaviour: Behaviour = () => undefined;
const received: { type: string | undefined; body: Buffer; path: string | undefined }[] = [];
let server: Server;
let port = 0;

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      received.push({ type: request.headers["content-type"], body, path: request.url });
      behaviour(request, response, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const json = (status: number, value: unknown): Behaviour => (_request, response) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
};
const client = (timeoutMs?: number) => createPdfprepClient({ host: "127.0.0.1", port }, timeoutMs === undefined ? {} : { timeoutMs });
const PDF = new TextEncoder().encode("%PDF-1.4 fixture");

async function failure(promise: Promise<unknown>): Promise<PdfprepError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PdfprepError) return error;
    throw error;
  }
  throw new Error("expected a PdfprepError");
}

describe("pdfprep client", () => {
  it("posts the file to /extract and returns the pages in order", async () => {
    behaviour = json(200, { pages: [{ text: "Page one" }, { text: "" }] });
    received.length = 0;
    expect(await client().extract(PDF, "application/pdf")).toEqual([{ text: "Page one" }, { text: "" }]);
    expect(received[0]).toMatchObject({ type: "application/pdf", path: "/extract" });
    expect(received[0]?.body.toString()).toBe("%PDF-1.4 fixture");
  });

  it("never sends a file over the cap, or an empty one", async () => {
    received.length = 0;
    expect((await failure(client().extract(new Uint8Array(PDFPREP_MAX_FILE_BYTES + 1), "application/pdf"))).reason).toBe("too_large");
    expect((await failure(client().extract(new Uint8Array(0), "image/png"))).reason).toBe("refused");
    expect(received).toHaveLength(0);
  });

  it("gives up at its deadline", async () => {
    behaviour = () => undefined; // never answers
    expect((await failure(client(200).extract(PDF, "application/pdf"))).reason).toBe("timeout");
  });

  it("reports a refusal of the sidecar by its status, without its text", async () => {
    behaviour = json(422, { error: "too_many_pages" });
    const error = await failure(client().extract(PDF, "application/pdf"));
    expect(error.reason).toBe("refused");
    expect(error.message).toBe("the reader answered 422");
  });

  it("refuses a reply that is not a list of pages, or is over its cap", async () => {
    behaviour = (_request, response) => response.end("not json");
    expect((await failure(client().extract(PDF, "application/pdf"))).reason).toBe("bad_reply");
    behaviour = json(200, { pages: [{ text: 7 }] });
    expect((await failure(client().extract(PDF, "application/pdf"))).reason).toBe("bad_reply");
    behaviour = json(200, { pages: [] });
    expect((await failure(client().extract(PDF, "application/pdf"))).reason).toBe("bad_reply");
    behaviour = (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ pages: [{ text: "x".repeat(3 * 1024 * 1024) }] }));
    };
    expect((await failure(client().extract(PDF, "application/pdf"))).reason).toBe("bad_reply");
  });

  it("reports a sidecar that cannot be reached", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const free = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    expect((await failure(createPdfprepClient({ host: "127.0.0.1", port: free }).extract(PDF, "application/pdf"))).reason).toBe("unreachable");
  });
});

// The real sidecar (deploy/pdfprep), only where one runs: PDFPREP_ADDRESS=host:port.
const real = process.env.PDFPREP_ADDRESS;
describe.runIf(real !== undefined && real !== "")("pdfprep sidecar", () => {
  it("reads the text of a one-page PDF", async () => {
    const [host = "", portText = ""] = (real ?? "").split(":");
    const text = "BT /F1 18 Tf 72 720 Td (Policy POL-FIXTURE-0001) Tj ET";
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
      `<< /Length ${String(text.length)} >>\nstream\n${text}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ];
    let pdf = "%PDF-1.4\n";
    const offsets: number[] = [];
    objects.forEach((body, index) => { offsets.push(pdf.length); pdf += `${String(index + 1)} 0 obj\n${body}\nendobj\n`; });
    const xref = pdf.length;
    pdf += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
    pdf += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
    const pages = await createPdfprepClient({ host, port: Number(portText) }).extract(new TextEncoder().encode(pdf), "application/pdf");
    expect(pages).toHaveLength(1);
    expect(pages[0]?.text).toContain("POL-FIXTURE-0001");
  });
});
