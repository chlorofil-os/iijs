// WEB-01 host (specs/19 "## WEB-01"): apps/web is a ChloroFilOS host app built on the published
// packages @chlorofil-os/core and @chlorofil-os/react (doc 13 §7, C-1). The framework is never patched.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// WEB-11 pwa: the client version checked against `/app-config` `min_client_version`, and an id
// that changes on every build (names the service worker's cache, so a deploy replaces it).
const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version?: string };
const CLIENT_VERSION = pkg.version ?? "0.0.0";
const BUILD_ID = `${CLIENT_VERSION}-${Date.now().toString(36)}`;

export default defineConfig({
  plugins: [react()],
  resolve: {
    // The shell package and the app must share one copy of each.
    dedupe: ["react", "react-dom", "@chlorofil-os/core"],
  },
  define: {
    __CLIENT_VERSION__: JSON.stringify(CLIENT_VERSION),
    __BUILD_ID__: JSON.stringify(BUILD_ID),
  },
  build: {
    target: "es2022",
    rollupOptions: {
      // WEB-11: the service worker is a second entry, emitted unhashed at the root as `sw.js` so
      // its scope is the whole app. It imports nothing, so it is one self-contained file.
      input: {
        index: fileURLToPath(new URL("./index.html", import.meta.url)),
        sw: fileURLToPath(new URL("./src/app/pwa/sw.ts", import.meta.url)),
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === "sw" ? "sw.js" : "assets/[name]-[hash].js"),
      },
    },
  },
  server: {
    host: "0.0.0.0",
    port: Number(process.env["PORT"]) || 5173,
    strictPort: true,
    // Dev-only: the proxy also serves a bare-IP catch-all, which a hostname list cannot match.
    allowedHosts: true,
    // Dev-only: both surfaces of the one backend (the ChloroFilOS contract at /api/chlorofil and the
    // domain API at /api/v1) are served by apps/api on API_PORT; in production they share the origin.
    // (confirm: API_PORT 3001 — stack.yml gives app_port 3000 to the Vite server.)
    proxy: {
      "/api": { target: `http://127.0.0.1:${Number(process.env["API_PORT"]) || 3001}`, changeOrigin: false },
      // AP-11 dynamic manifest and AP-09 fs-driver downloads, served by apps/api at the site root.
      "/manifest.webmanifest": { target: `http://127.0.0.1:${Number(process.env["API_PORT"]) || 3001}`, changeOrigin: false },
      "/storage/download": { target: `http://127.0.0.1:${Number(process.env["API_PORT"]) || 3001}`, changeOrigin: false },
    },
  },
});
