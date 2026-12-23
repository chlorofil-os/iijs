/**
 * AP-00 wiring: the built PWA, served by the web role on the one origin of doc 20 §7 (`WEB_ROOT`).
 * Every file is read at start, so a request picks a known path and never reaches the file system.
 */
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { etag } from "../platform/http/index.js";

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/** Paths of the app that are pages: each answers with index.html, any other unknown path is 404. */
const PAGES: readonly string[] = ["/", "/sign-in", "/auth/magic", "/invite", "/quotes/verify", "/quotes/shared"];

/** The policy of the app's pages: own scripts only; React sets inline styles; brand images are https URLs. */
const PAGE_POLICY = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

interface ClientFile {
  body: Buffer;
  mediaType: string;
  tag: string;
  immutable: boolean;
}

/** The files under `root` by URL path. Refuses a folder without index.html: a build is missing. */
export async function readClient(root: string): Promise<Map<string, ClientFile>> {
  const files = new Map<string, ClientFile>();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    const path = `/${relative(root, full).split(sep).join("/")}`;
    const body = await readFile(full);
    files.set(path, {
      body,
      mediaType: MEDIA_TYPES[extname(entry.name)] ?? "application/octet-stream",
      tag: `W/"${createHash("sha256").update(body).digest("base64url").slice(0, 32)}"`,
      immutable: path.startsWith("/assets/"),
    });
  }
  if (!files.has("/index.html")) throw new Error("WEB_ROOT holds no index.html");
  return files;
}

/** Mounts the client: hashed assets are cached for a year, everything else is revalidated. */
export async function mountClient(server: FastifyInstance, root: string): Promise<void> {
  const files = await readClient(root);
  const serve = (file: ClientFile) => async (request: FastifyRequest, reply: FastifyReply) => {
    void reply.header("cache-control", file.immutable ? "public, max-age=31536000, immutable" : "no-cache");
    void reply.header("content-security-policy", PAGE_POLICY).header("referrer-policy", "same-origin");
    if (etag(request, reply, file.tag)) return reply.send();
    return reply.type(file.mediaType).send(file.body);
  };
  for (const [path, file] of files) if (path !== "/index.html") server.get(path, serve(file));
  const index = files.get("/index.html");
  if (index) for (const page of PAGES) server.get(page, serve(index));
}
