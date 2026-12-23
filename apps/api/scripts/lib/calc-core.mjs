// Loads packages/calc-core (TypeScript source, `.js` import specifiers) for the plain-node seed scripts.
// calc-core ships no build: it is bundled once per run with esbuild into apps/api/dist (git-ignored) and imported.
// (confirm: esbuild comes hoisted from Vite, as for scripts/dev.mjs; interim until OPS give the scripts a TS runner.)
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.join(here, '..', '..');
const entry = path.join(apiRoot, '..', '..', 'packages', 'calc-core', 'src', 'index.ts');
const outfile = path.join(apiRoot, 'dist', 'seed-calc-core.mjs');

// A release image holds the bundle made by scripts/build.mjs and neither the source nor esbuild.
if (existsSync(entry)) {
const { build } = await import('esbuild');
mkdirSync(path.dirname(outfile), { recursive: true });
await build({
  entryPoints: [entry],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile,
  logLevel: 'warning',
});
}

/** The calc-core public surface (CC-03 parseRateCard / canonicalise, CC-04 parseGuideline / canonicaliseGuideline,
 *  CC-11 validateRateCard / validateGuideline, ...). */
export const core = await import(pathToFileURL(outfile).href);
