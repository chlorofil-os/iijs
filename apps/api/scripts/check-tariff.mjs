// Read-only check of a stored rate card (AP-04): recomputes the checksum (SHA-256 over CC-03 `canonicalise`) and the
// CC-11 `validateRateCard` report, with the cell diff against the card in force before it when there is one.
//   npm run db:check-tariff -w apps/api -- RC-2022-23
// Env: same as db:migrate. Exit 1 on any error; warnings and review-required cells are listed, never fixed.
// Runs in a transaction that is rolled back: nothing is written.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { parseCard, parseRange, readCard } from './lib/tariff-card.mjs';

// Scales of doc 05 §4 / doc 09 §2: the schema itself is checked, the values are checked by CC-03 when parsed.
const SCALES = { rate_percent: [7, 3], component_amount: [12, 2], lower_bound: [12, 3], upper_bound: [12, 3], parameter_value: [12, 3] };

async function loadStored(client, core, row) {
  const { validFrom, validTo } = parseRange(row.vd);
  const content = await readCard(client, row.rate_card_id);
  const { card, checksum } = parseCard(core, { rateCardCode: row.rate_card_code, validFrom, validTo, checksum: row.checksum ?? '-' }, content);
  return { card, checksum, content };
}

/**
 * Checks one stored card. Returns { errors, warnings, review, diff, counts, status, validDuring }; errors are strings,
 * warnings the CC-11 warning findings as strings. Used by seed.mjs before a card leaves draft.
 */
export async function runChecks(client, core, rateCardCode, { expectedChecksum } = {}) {
  const errors = [], warnings = [];
  const row = (await client.query(
    'select rate_card_id, rate_card_code, status, checksum, valid_during::text vd from tariff.cards where rate_card_code = $1', [rateCardCode])).rows[0];
  if (!row) return { errors: [`card ${rateCardCode} not found`], warnings, review: [], diff: [], counts: {} };
  if (!row.vd) return { errors: [`card ${rateCardCode} has no valid_during`], warnings, review: [], diff: [], counts: {}, status: row.status };

  let stored;
  try {
    stored = await loadStored(client, core, row);
  } catch (e) {
    return { errors: [`card ${rateCardCode} does not parse (CC-03): ${e.message}`], warnings, review: [], diff: [], counts: {}, status: row.status, validDuring: row.vd };
  }
  const { card, checksum, content } = stored;
  const counts = Object.fromEntries(Object.entries(content).map(([t, r]) => [t, r.length]));

  // 1. checksum: recorded (validated / published) and equal to the recomputed one; for a draft, equal to the input's
  if (row.status !== 'draft') {
    if (!row.checksum) errors.push('checksum is not recorded');
    else if (row.checksum !== checksum) errors.push(`stored checksum ${row.checksum.slice(0, 12)} differs from recomputed ${checksum.slice(0, 12)}`);
  }
  if (expectedChecksum && expectedChecksum !== checksum) errors.push(`stored content hashes to ${checksum.slice(0, 12)}, the seed input to ${expectedChecksum.slice(0, 12)}`);

  // 2. column scales
  const { rows: cols } = await client.query(
    `select table_name t, column_name c, numeric_precision p, numeric_scale s from information_schema.columns
      where table_schema = 'tariff' and table_name = any($1) and data_type = 'numeric'`, [Object.keys(content)]);
  for (const col of cols) {
    const want = SCALES[col.c];
    if (want && (col.p !== want[0] || col.s !== want[1])) errors.push(`${col.t}.${col.c} is numeric(${col.p},${col.s}), expected numeric(${want})`);
  }

  // 3. CC-11 structural rules, with the diff against the card in force the day before this one starts
  let previous;
  const prevRow = (await client.query(
    `select rate_card_id, rate_card_code, status, checksum, valid_during::text vd from tariff.cards
      where rate_card_code <> $1 and status = 'published' and valid_during @> (lower($2::daterange) - 1)`, [rateCardCode, row.vd])).rows[0];
  if (prevRow) {
    try { previous = (await loadStored(client, core, prevRow)).card; } catch { previous = undefined; }
  }
  const report = core.validateRateCard(card, previous);
  const fmt = (f) => `[${f.rule}] ${f.table} ${f.key}: ${f.message}`;
  for (const f of report.findings) (f.severity === 'error' ? errors : warnings).push(fmt(f));

  const review = [
    ...card.ownDamageRates.filter((r) => r.isReviewRequired).map((r) => `own_damage_rates ${[r.vehicleClass, r.zone, r.powertrain, r.subclass, r.ageSlab, r.bandCode].join('/')} = ${r.rate.toString()}`),
    ...card.thirdPartyAmounts.filter((r) => r.isReviewRequired).map((r) => `third_party_amounts ${[r.vehicleClass, r.component, r.powertrain, r.subclass, r.bandCode, r.tenureYears].join('/')} = ${r.amount.toString()}`),
  ];
  const diff = (report.diff ?? []).map((d) => `${d.table} ${d.key}: ${d.from ?? '(none)'} -> ${d.to ?? '(none)'}${d.changePercent ? ` (${d.changePercent}%)` : ''}`);
  return { errors, warnings, review, diff, previous: prevRow?.rate_card_code, counts, status: row.status, validDuring: row.vd, checksum };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const url = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) { console.error('db:check-tariff: set MIGRATE_DATABASE_URL or DATABASE_URL'); process.exit(2); }
  const { core } = await import('./lib/calc-core.mjs');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('begin read only');
    await client.query("select set_config('app.actor_kind', 'system', true)");
    await client.query('set local search_path = pg_catalog, public');
    if ((await client.query("select current_user <> 'calc_migrator' as sw")).rows[0].sw) await client.query('set local role calc_migrator');
    const codes = process.argv.slice(2).filter((a) => a !== '--');
    if (codes.length === 0) codes.push(...(await client.query('select rate_card_code from tariff.cards order by lower(valid_during) nulls last, rate_card_code')).rows.map((r) => r.rate_card_code));
    if (codes.length === 0) { console.log('no rate cards stored'); process.exitCode = 1; }
    let failed = 0;
    for (const code of codes) {
      const r = await runChecks(client, core, code);
      console.log(`${code}: status=${r.status} valid_during=${r.validDuring} checksum=${r.checksum?.slice(0, 12) ?? '-'} rows=${JSON.stringify(r.counts)}`);
      console.log(`errors: ${r.errors.length}`); r.errors.forEach((e) => console.log(`  ERROR ${e}`));
      console.log(`warnings: ${r.warnings.length}`); r.warnings.forEach((e) => console.log(`  WARN  ${e}`));
      console.log(`review-required cells: ${r.review.length}`); r.review.forEach((e) => console.log(`  REVIEW ${e}`));
      if (r.previous) { console.log(`diff from ${r.previous}: ${r.diff.length}`); r.diff.forEach((e) => console.log(`  DIFF  ${e}`)); }
      if (r.errors.length) failed++;
    }
    if (failed) process.exitCode = 1;
  } finally { await client.query('rollback').catch(() => {}); await client.end(); }
}
