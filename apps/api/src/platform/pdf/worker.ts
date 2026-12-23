// AP-14 pdf, the renderer (specs/16 "## AP-14", behaviours 1, 2, 6): one headless Chromium per
// worker process, driven by Playwright (doc 13 C-13), HTML to PDF with `page.pdf()`, A4
// portrait.
//
//  - The browser is launched on the first render, not at start-up: a worker without a browser
//    still boots, and its PDF jobs fail and retry (then dead-letter) until one is installed.
//    The app never downloads a browser; the image provides it (`PDF_CHROMIUM_PATH`).
//  - Every render gets a fresh context: JavaScript off, offline, every request aborted, so the
//    page reaches nothing outside the HTML it was given.
//  - Concurrency is bounded per process; the queue's backlog never blocks other queues.
import { chromium } from "playwright-core";
import type { Browser } from "playwright-core";
import type { PdfConfig } from "../config/index.js";
import type { Logger } from "../observability/index.js";

export interface PdfRenderer {
  render(html: string): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** Renders in parallel per process at most. (confirm) */
const MAX_CONCURRENT_RENDERS = 2;
/** Upper bound of one render (NFR-2: ready < 5 s p95). (confirm) */
const RENDER_TIMEOUT_MS = 15_000;

export class PdfRenderError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PdfRenderError";
  }
}

/** A counting semaphore. */
function limiter(max: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (fn) => {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    active += 1;
    try {
      return await fn();
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
}

export function createChromiumRenderer(config: PdfConfig, log: Logger): PdfRenderer {
  let browser: Promise<Browser> | undefined;
  let closed = false;
  const limit = limiter(MAX_CONCURRENT_RENDERS);

  function launch(): Promise<Browser> {
    if (closed) return Promise.reject(new PdfRenderError("renderer is closed"));
    if (browser === undefined) {
      const launching = chromium
        .launch({
          headless: true,
          ...(config.chromiumPath === undefined ? {} : { executablePath: config.chromiumPath }),
        })
        .then((started) => {
          // A crashed browser is replaced on the next render.
          started.on("disconnected", () => {
            if (browser === launching) browser = undefined;
          });
          log.info("pdf: chromium started", { version: started.version() });
          return started;
        });
      launching.catch((error: unknown) => {
        if (browser === launching) browser = undefined;
        log.error("pdf: chromium did not start", { error });
      });
      browser = launching;
    }
    return browser;
  }

  return {
    render(html) {
      return limit(async () => {
        let instance: Browser;
        try {
          instance = await launch();
        } catch (error) {
          throw new PdfRenderError("chromium is not available", { cause: error });
        }
        const context = await instance.newContext({ javaScriptEnabled: false, offline: true });
        try {
          await context.route("**/*", (route) => route.abort());
          const tab = await context.newPage();
          tab.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await tab.setContent(html, { waitUntil: "load", timeout: RENDER_TIMEOUT_MS });
          const pdf = await tab.pdf({ format: "A4", landscape: false, printBackground: true, preferCSSPageSize: true });
          return new Uint8Array(pdf.buffer, pdf.byteOffset, pdf.byteLength);
        } catch (error) {
          throw new PdfRenderError("render failed", { cause: error });
        } finally {
          await context.close().catch(() => undefined);
        }
      });
    },

    async close() {
      closed = true;
      const current = browser;
      browser = undefined;
      if (current === undefined) return;
      try {
        await (await current).close();
      } catch {
        // never started, or already gone
      }
    },
  };
}
