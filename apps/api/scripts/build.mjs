// Bundles the server for a release image: dist/main.mjs, dist/create-admin.mjs, dist/smoke-calc.mjs and the calc-core the seed scripts load.
// npm packages stay external: the image installs them from the lockfile.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const core = join(root, '../../packages/calc-core/src/index.ts');
const shared = { bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning', outExtension: { '.js': '.mjs' }, outdir: join(root, 'dist') };
await build({ ...shared, entryPoints: [join(root, 'src/main.ts'), join(root, 'src/create-admin.ts'), join(root, 'src/smoke-calc.ts')], packages: 'external', alias: { '@calc-v2/calc-core': core }, sourcemap: true });
await build({ ...shared, entryPoints: { 'seed-calc-core': core } });
