// AP-04 seed (specs/16 "## AP-04", LLD tests; rules doc 09 §2): a second run writes nothing; a changed input for a
// published card is refused and nothing is overwritten; the counts match doc 09 §2; the three rate cards do not overlap
// and leave no gap from 2022-06-01.
//
// These tests need the migrated and seeded database (they run in the dev box or CI, never on a host; the CI job runs
// `db:seed` before `npm run check`). The runner is started as a child process with the environment it is given;
// MIGRATE_DATABASE_URL (preferred) or DATABASE_URL is the connection, as for db:seed itself. The read-back queries
// run in a read-only transaction as calc_migrator with the system actor, as the runner does.
// The seed run of the first test is the one that makes the database match its input (idempotent, doc 09 §1); every
// later run must write nothing. (confirm: the specs do not say how the test reaches the database.)
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.join(here, '..');
const repoRoot = path.join(apiRoot, '..', '..');
const seedsDir = path.join(apiRoot, 'db', 'seeds');
const tariffFile = path.join(repoRoot, 'specs', 'reference', 'tariff-2022-23-seed.json');
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

const CARD_CODES = ['RC-2022-23', 'RC-2024-01', 'RC-2025-09'];
const GUIDELINE_CODES = ['IRDAI-BASE-2022', 'IRDAI-2026-4LAYER'];
const insurerSlugs = readJson(path.join(seedsDir, 'insurers.json')).insurers.map((i) => i.slug);
const userEmails = readJson(path.join(seedsDir, 'system-users.json')).users.map((u) => u.email.toLowerCase());

function databaseUrl() {
  const url = process.env.MIGRATE_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) throw new Error('AP-04 seed tests need MIGRATE_DATABASE_URL or DATABASE_URL (the migrated dev database); run them in the dev box');
  return url;
}

/** Runs `node scripts/seed.mjs` with extra env; returns { status, out } (stdout and stderr together). */
function runSeed(env = {}) {
  const r = spawnSync(process.execPath, [path.join(here, 'seed.mjs')], {
    cwd: apiRoot,
    env: { ...process.env, MIGRATE_DATABASE_URL: databaseUrl(), ...env },
    encoding: 'utf8',
    timeout: 240_000,
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

let client;
/** One read-only transaction as the runner reads: calc_migrator, system actor. */
async function read(sql, params = []) {
  await client.query('begin read only');
  try {
    await client.query("select set_config('app.actor_kind', 'system', true)");
    if ((await client.query("select current_user <> 'calc_migrator' as sw")).rows[0].sw) await client.query('set local role calc_migrator');
    return (await client.query(sql, params)).rows;
  } finally {
    await client.query('rollback');
  }
}

/** Row version (ctid, xmin) of every row the seed owns: any insert, update or delete changes it. */
async function snapshot() {
  const v = 'ctid::text c, xmin::text x';
  const cards = '(select rate_card_id from tariff.cards where rate_card_code = any($1))';
  const guidelines = '(select guideline_id from tariff.guideline_cards where guideline_code = any($1))';
  const queries = {
    vehicle_classes: [`select ${v} from catalog.vehicle_classes`, []],
    insurers: [`select ${v} from catalog.insurers where slug = any($1)`, [insurerSlugs]],
    users: [`select ${v} from iam.users where lower(email_address) = any($1)`, [userEmails]],
    cards: [`select ${v} from tariff.cards where rate_card_code = any($1)`, [CARD_CODES]],
    ...Object.fromEntries(['bands', 'own_damage_rates', 'third_party_amounts', 'parameters', 'tax_rules'].map((t) =>
      [t, [`select ${v} from tariff.${t} where rate_card_id in ${cards}`, [CARD_CODES]]])),
    guideline_cards: [`select ${v} from tariff.guideline_cards where guideline_code = any($1)`, [GUIDELINE_CODES]],
    override_rules: [`select ${v} from tariff.guideline_override_rules where guideline_id in ${guidelines}`, [GUIDELINE_CODES]],
    disclosure_rules: [`select ${v} from tariff.guideline_disclosure_rules where guideline_id in ${guidelines}`, [GUIDELINE_CODES]],
  };
  const out = {};
  for (const [name, [q, params]] of Object.entries(queries)) {
    out[name] = (await read(`${q} order by 1`, params)).map((r) => `${r.c}|${r.x}`);
  }
  return out;
}

beforeAll(async () => {
  client = new pg.Client({ connectionString: databaseUrl() });
  await client.connect();
  // bring the database to the seed input first (a no-op where CI or the dev box already seeded it)
  const first = runSeed();
  if (first.status !== 0) throw new Error(`db:seed failed before the tests (exit ${first.status}):\n${first.out}`);
}, 300_000);

afterAll(async () => {
  await client?.end();
});

describe('AP-04 seed runner', () => {
  it('a second run writes nothing and reports every unit unchanged', async () => {
    const before = await snapshot();
    const second = runSeed();
    expect(second.status, second.out).toBe(0);
    expect(second.out).toMatch(/done: all units unchanged/);
    expect(second.out).not.toMatch(/\b(created|updated|drift|FAILED|REFUSING)\b/);
    expect(await snapshot()).toEqual(before);
  }, 300_000);

  it('refuses a changed input for a published card, with the failing unit, and overwrites nothing', async () => {
    // one OD rate of the first card changed by 0.001 (still a 3-dp decimal string, so it parses)
    const seed = readJson(tariffFile);
    const row = seed.od_rates[0];
    const [i, f] = row.rate_pct.split('.');
    const bumped = (BigInt(i + f) + 1n).toString().padStart(i.length + f.length, '0');
    row.rate_pct = `${bumped.slice(0, -f.length) || '0'}.${bumped.slice(-f.length)}`;
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ap04-seed-test-'));
    try {
      const changed = path.join(dir, 'tariff-2022-23-seed.json');
      writeFileSync(changed, JSON.stringify(seed));
      const before = await snapshot();
      const checksumBefore = await read("select checksum, status from tariff.cards where rate_card_code = 'RC-2022-23'");
      const r = runSeed({ TARIFF_SEED_FILE: changed });
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toMatch(/tariff\.cards RC-2022-23: REFUSING/);
      expect(await snapshot()).toEqual(before);
      expect(await read("select checksum, status from tariff.cards where rate_card_code = 'RC-2022-23'")).toEqual(checksumBefore);
      expect(checksumBefore[0]?.status).toBe('published');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 300_000);

  it('the counts match doc 09 §2', async () => {
    // catalog.vehicle_classes: 9, created by migration 0003 and only verified
    expect((await read('select count(*)::int n from catalog.vehicle_classes'))[0].n).toBe(9);

    // catalog.insurers: 37 (8 health, 2 non_motor, 4 inactive legacy entries); a renamed insurer keeps its slug
    expect(insurerSlugs).toHaveLength(37);
    const insurers = await read('select slug, insurer_name, lines_of_business, is_active from catalog.insurers where slug = any($1)', [insurerSlugs]);
    expect(insurers).toHaveLength(37);
    expect(insurers.filter((i) => i.lines_of_business.includes('health'))).toHaveLength(8);
    expect(insurers.filter((i) => i.lines_of_business.includes('non_motor')).map((i) => i.slug).sort()).toEqual(['agriculture-insurance-company-of-india', 'ecgc']);
    expect(insurers.filter((i) => !i.is_active).map((i) => i.slug).sort()).toEqual(['apollo-munich-health', 'bharti-axa-general', 'dhfl-general', 'reliance-health']);
    expect(insurers.find((i) => i.slug === 'bajaj-allianz-general')?.insurer_name).toBe('Bajaj General');

    // iam.users: 2 disabled system users, no roles, maker and checker
    const users = await read('select user_id, status from iam.users where lower(email_address) = any($1)', [userEmails]);
    expect(users).toHaveLength(2);
    expect(users.every((u) => u.status === 'disabled')).toBe(true);

    // tariff.cards: 3 published cards, approver differs from creator, each the seed's maker and checker
    const cards = await read(
      'select rate_card_code, status, checksum, created_by_user_id, approved_by_user_id from tariff.cards where rate_card_code = any($1) order by rate_card_code', [CARD_CODES]);
    expect(cards.map((c) => c.rate_card_code)).toEqual(CARD_CODES);
    const ids = users.map((u) => u.user_id);
    for (const c of cards) {
      expect(c.status).toBe('published');
      expect(c.checksum).toMatch(/^[0-9a-f]{64}$/);
      expect(ids).toContain(c.created_by_user_id);
      expect(ids).toContain(c.approved_by_user_id);
      expect(c.approved_by_user_id).not.toBe(c.created_by_user_id);
    }
    expect(new Set(cards.map((c) => c.checksum)).size).toBe(3);

    // per card: bands 67, own_damage_rates 165, third_party_amounts 115, parameters 51, tax_rules 3 (the deltas only set rows)
    const rows = await read(`
      select c.rate_card_code,
             (select count(*)::int from tariff.bands t where t.rate_card_id = c.rate_card_id) bands,
             (select count(*)::int from tariff.own_damage_rates t where t.rate_card_id = c.rate_card_id) own_damage_rates,
             (select count(*)::int from tariff.third_party_amounts t where t.rate_card_id = c.rate_card_id) third_party_amounts,
             (select count(*)::int from tariff.parameters t where t.rate_card_id = c.rate_card_id) parameters,
             (select count(*)::int from tariff.tax_rules t where t.rate_card_id = c.rate_card_id) tax_rules
        from tariff.cards c where c.rate_card_code = any($1) order by c.rate_card_code`, [CARD_CODES]);
    expect(rows).toEqual(CARD_CODES.map((rate_card_code) =>
      ({ rate_card_code, bands: 67, own_damage_rates: 165, third_party_amounts: 115, parameters: 51, tax_rules: 3 })));

    // RC-2022-23: 26 review-required cells (12 OD, 14 TP), loaded from the JSON needs_review unchanged
    const review = (await read(`
      select (select count(*)::int from tariff.own_damage_rates t where t.rate_card_id = c.rate_card_id and t.is_review_required) od,
             (select count(*)::int from tariff.third_party_amounts t where t.rate_card_id = c.rate_card_id and t.is_review_required) tp
        from tariff.cards c where c.rate_card_code = 'RC-2022-23'`))[0];
    expect(review).toEqual({ od: 12, tp: 14 });

    // values unchanged: GOODS_TP is 12% on RC-2022-23 and RC-2024-01, 5% on RC-2025-09; STD 18% on all three
    const tax = await read(`
      select c.rate_card_code, t.vehicle_class_code, t.tax_group_code, t.rate_percent::text rate_percent
        from tariff.tax_rules t join tariff.cards c using (rate_card_id)
       where c.rate_card_code = any($1) order by 1, 2`, [CARD_CODES]);
    const rate = (code, cls) => tax.find((t) => t.rate_card_code === code && t.vehicle_class_code === cls)?.rate_percent;
    for (const code of CARD_CODES) expect(rate(code, '*')).toBe('18.000');
    expect([rate('RC-2022-23', 'gcv-three-wheeler'), rate('RC-2024-01', 'gcv-three-wheeler'), rate('RC-2025-09', 'gcv-three-wheeler')]).toEqual(['12.000', '12.000', '5.000']);
    expect([rate('RC-2022-23', 'gcv-four-wheeler'), rate('RC-2024-01', 'gcv-four-wheeler'), rate('RC-2025-09', 'gcv-four-wheeler')]).toEqual(['12.000', '12.000', '5.000']);

    // tariff.guideline_cards: 2 published, with the ranges of M-6; the four-layer card covers two-wheeler and
    // private-car only and keeps the two-section rows under '*'
    const guidelines = await read(
      "select guideline_code, status, valid_during::text vd from tariff.guideline_cards where guideline_code = any($1) order by lower(valid_during)", [GUIDELINE_CODES]);
    expect(guidelines).toEqual([
      { guideline_code: 'IRDAI-BASE-2022', status: 'published', vd: '[2022-06-01,2026-12-15)' },
      { guideline_code: 'IRDAI-2026-4LAYER', status: 'published', vd: '[2026-12-15,)' },
    ]);
    const classes = await read(`
      select distinct d.vehicle_class_code from tariff.guideline_disclosure_rules d join tariff.guideline_cards g using (guideline_id)
       where g.guideline_code = 'IRDAI-2026-4LAYER' order by 1`);
    expect(classes.map((c) => c.vehicle_class_code)).toEqual(['*', 'private-car', 'two-wheeler']);
  }, 60_000);

  it('the three rate cards do not overlap and leave no gap from 2022-06-01', async () => {
    const cards = await read(`
      select rate_card_code, lower(valid_during)::text lo, upper(valid_during)::text hi, upper_inf(valid_during) open_ended,
             lower_inc(valid_during) lo_inc, upper_inc(valid_during) hi_inc
        from tariff.cards where rate_card_code = any($1) order by lower(valid_during)`, [CARD_CODES]);
    expect(cards).toEqual([
      { rate_card_code: 'RC-2022-23', lo: '2022-06-01', hi: '2024-01-05', open_ended: false, lo_inc: true, hi_inc: false },
      { rate_card_code: 'RC-2024-01', lo: '2024-01-05', hi: '2025-09-22', open_ended: false, lo_inc: true, hi_inc: false },
      { rate_card_code: 'RC-2025-09', lo: '2025-09-22', hi: null, open_ended: true, lo_inc: true, hi_inc: false },
    ]);
    for (let n = 1; n < cards.length; n++) expect(cards[n].lo).toBe(cards[n - 1].hi);
    const overlaps = await read(`
      select count(*)::int n from tariff.cards a join tariff.cards b on a.rate_card_code < b.rate_card_code and a.valid_during && b.valid_during
       where a.rate_card_code = any($1) and b.rate_card_code = any($1)`, [CARD_CODES]);
    expect(overlaps[0].n).toBe(0);
    // together they cover every day from 2022-06-01 on and nothing before it (those dates price as tariff_missing)
    const union = await read('select range_agg(valid_during)::text r from tariff.cards where rate_card_code = any($1)', [CARD_CODES]);
    expect(union[0].r).toBe('{[2022-06-01,)}');
  }, 60_000);
});
