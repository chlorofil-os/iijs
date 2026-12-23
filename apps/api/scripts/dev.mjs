// Dev-only launcher of the API (`npm run dev -w apps/api`): fills the AP-01 keys the dev stack does
// not inject with development values, bundles src/main.ts (AP-00 entry) with esbuild and runs it as role web and role worker.
// Refuses to run when NODE_ENV is production. Never used to build or run a release.
// (confirm: interim until OPS land a proper dev runner; esbuild comes hoisted from Vite.)
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env };
if (env.NODE_ENV === 'production') {
  console.error('api dev: refused, NODE_ENV is production');
  process.exit(1);
}

/** The dev stack's DATABASE_URL (owner role) with another role's login. */
function asRole(url, role, password) {
  const parsed = new URL(url);
  parsed.username = role;
  parsed.password = password;
  return parsed.toString();
}

/** Creates this machine's key-encryption key once; fields encrypted with a lost key cannot be read. */
function ensureDevKey(path) {
  if (existsSync(path)) return;
  writeFileSync(path, `${JSON.stringify({ 1: randomBytes(32).toString('base64') })}\n`, { mode: 0o600, flag: 'wx' });
}

const ownerUrl = env.DATABASE_URL ?? 'postgresql://calc_v2:calc_v2@postgres:5432/calc_v2_dev';
const defaults = {
  NODE_ENV: 'development',
  HTTP_HOST: '127.0.0.1',
  HTTP_PORT: env.API_PORT ?? '3001',
  PUBLIC_ORIGIN: `https://app.${env.SSMD_DOMAIN ?? 'calc-v2.test'}`,
  TRUSTED_PROXIES: '127.0.0.1',
  DATABASE_POOL_MAX: '5',
  CRYPTO_PEPPER: 'dev-only-pepper-not-a-secret',
  KEY_DRIVER: 'file',
  KEY_REF: join(root, '.dev-kek'),
  KEY_ACTIVE_VERSION: '1',
  STORAGE_DRIVER: 'fs',
  STORAGE_FS_ROOT: '/tmp/calc-v2-storage',
  OTP_DRIVER: 'console',
  EMAIL_DRIVER: 'console',
  LLM_DRIVER: 'off',
  ...(existsSync('/usr/bin/chromium') ? { PDF_CHROMIUM_PATH: '/usr/bin/chromium' } : {}),
  // IAM dev sign-in (doc 14 §8): a fixed seeded user; the server refuses this key in production.
  DEV_SIGN_IN_EMAIL: 'dev.admin@calc-v2.test',
};
for (const [key, value] of Object.entries(defaults)) {
  if (env[key] === undefined || env[key] === '') env[key] = value;
}
if (env.KEY_REF === defaults.KEY_REF) ensureDevKey(env.KEY_REF);
// The server connects as calc_app / calc_readonly (doc 05 §11.2), never as the owner role.
// `npm run db:migrate` with CALC_APP_PASSWORD / CALC_READONLY_PASSWORD set gives them a login.
env.DATABASE_URL = asRole(ownerUrl, 'calc_app', env.CALC_APP_PASSWORD ?? 'calc_app_dev');
env.DATABASE_READONLY_URL ??= asRole(ownerUrl, 'calc_readonly', env.CALC_READONLY_PASSWORD ?? 'calc_readonly_dev');

const outdir = join(root, 'dist');
mkdirSync(outdir, { recursive: true });
await build({
  entryPoints: [join(root, 'src/main.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  // Workspace calc-core ships TypeScript sources. Bundle it with the API.
  alias: { '@calc-v2/calc-core': join(root, '../../packages/calc-core/src/index.ts') },
  sourcemap: true,
  outfile: join(outdir, 'main.mjs'),
  logLevel: 'warning',
});

const child = spawn(process.execPath, ['--enable-source-maps', join(outdir, 'main.mjs'), '--role', 'web'], { env, stdio: 'inherit' });
// AP-00 worker role (pg-boss workers and schedules: document scans, notifications, PDFs,
// housekeeping) next to the web role; its health listener takes the next port. A failing worker
// is logged and does not stop the web role. (confirm: API_WORKER_PORT; DEV_WORKER=0 turns it off)
let worker;
if (env.DEV_WORKER !== '0') {
  const workerEnv = { ...env, HTTP_PORT: env.API_WORKER_PORT ?? String(Number(env.HTTP_PORT) + 1) };
  worker = spawn(process.execPath, ['--enable-source-maps', join(outdir, 'main.mjs'), '--role', 'worker'], { env: workerEnv, stdio: 'inherit' });
  worker.on('exit', (code) => console.error(`api dev: worker exited (${code ?? 'signal'})`));
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child.kill(signal);
    worker?.kill(signal);
  });
}
child.on('exit', (code) => {
  worker?.kill('SIGTERM');
  process.exit(code ?? 1);
});
