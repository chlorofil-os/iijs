// AP-04 idempotent master-data seed runner (specs/16 "## AP-04", doc 09).
//   npm run db:seed -w apps/api
// Env: MIGRATE_DATABASE_URL (preferred) or DATABASE_URL (as db:migrate); runs as calc_migrator
//      (SET LOCAL ROLE when connected as another user) with app.actor_kind = 'system'. SEEDS_DIR (default ../db/seeds),
//      TARIFF_SEED_FILE (default <repo>/specs/reference/tariff-2022-23-seed.json, read in place).
// One unit = one transaction; each reports created / updated / unchanged. No ledger table: state is compared with the
// seed input, so a re-run writes nothing. Drift (a stored row that differs from the seed input) is never overwritten
// and never reported as unchanged: the run prints it and exits with status 1. A validated or published card is never
// overwritten either: if its seed input no longer hashes to the stored checksum the run fails with REFUSING (ship the
// change as a new card). Rate cards are checked with calc-core (CC-03 parse + canonical checksum, CC-11 rules) and
// guideline cards with CC-04 (parse + canonical checksum) and CC-11 validateGuideline before they leave draft.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { runChecks } from './check-tariff.mjs';
import { core } from './lib/calc-core.mjs';
import { COLS, SEED_MAP, applyDelta, normaliseSeed, parseCard, parseRange, readCard, toRange } from './lib/tariff-card.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..', '..', '..');
const seedsDir = path.resolve(process.env.SEEDS_DIR ?? path.join(here, '..', 'db', 'seeds'));
const tariffFile = path.resolve(process.env.TARIFF_SEED_FILE ?? path.join(repoRoot, 'specs', 'reference', 'tariff-2022-23-seed.json'));
const url = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) {
  console.error('db:seed: set MIGRATE_DATABASE_URL or DATABASE_URL');
  process.exit(2);
}
const readJson = async (f) => JSON.parse(await readFile(f, 'utf8'));
const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

// ---------------------------------------------------------------- shape checks of the seed files
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
function checkKeys(where, obj, required, optional) {
  if (!isObject(obj)) throw new Error(`${where}: expected an object`);
  for (const k of required) if (!(k in obj)) throw new Error(`${where}: missing "${k}"`);
  for (const k of Object.keys(obj)) if (!required.includes(k) && !optional.includes(k) && k !== '_note' && k !== 'needs_input') throw new Error(`${where}: unknown key "${k}"`);
}
function validateInsurers(doc, file) {
  checkKeys(file, doc, ['insurers'], []);
  if (!Array.isArray(doc.insurers) || doc.insurers.length === 0) throw new Error(`${file}: "insurers" must be a non-empty array`);
  const seen = new Set();
  doc.insurers.forEach((i, n) => {
    const where = `${file} insurers[${n}]`;
    checkKeys(where, i, ['slug', 'name', 'lines_of_business', 'is_active'], []);
    if (typeof i.slug !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(i.slug)) throw new Error(`${where}: slug must be lower-case letters, digits and hyphens`);
    if (seen.has(i.slug)) throw new Error(`${where}: duplicate slug "${i.slug}"`);
    seen.add(i.slug);
    if (!nonEmptyString(i.name)) throw new Error(`${where}: name must be a non-empty string`);
    if (!Array.isArray(i.lines_of_business) || i.lines_of_business.length === 0 || !i.lines_of_business.every((l) => ['motor', 'health', 'non_motor'].includes(l))) {
      throw new Error(`${where}: lines_of_business must be a non-empty array of motor, health, non_motor`);
    }
    if (typeof i.is_active !== 'boolean') throw new Error(`${where}: is_active must be a boolean`);
  });
  return doc.insurers;
}
function validateSystemUsers(doc, file) {
  checkKeys(file, doc, ['users'], []);
  if (!Array.isArray(doc.users) || doc.users.length !== 2) throw new Error(`${file}: "users" must hold exactly two users (maker and checker)`);
  const seen = new Set();
  doc.users.forEach((u, n) => {
    const where = `${file} users[${n}]`;
    checkKeys(where, u, ['name', 'email'], []);
    if (!nonEmptyString(u.name)) throw new Error(`${where}: name must be a non-empty string`);
    if (!nonEmptyString(u.email) || !u.email.includes('@')) throw new Error(`${where}: email must be an address`);
    const key = u.email.toLowerCase();
    if (seen.has(key)) throw new Error(`${where}: duplicate email "${u.email}"`);
    seen.add(key);
  });
  return doc.users;
}
function validateTimeline(doc, file) {
  checkKeys(file, doc, ['rate_cards'], []);
  if (!Array.isArray(doc.rate_cards) || doc.rate_cards.length === 0) throw new Error(`${file}: "rate_cards" must be a non-empty array`);
  doc.rate_cards.forEach((c, n) => {
    const where = `${file} rate_cards[${n}]`;
    checkKeys(where, c, ['rate_card_code', 'valid_from'], ['source', 'delta']);
    if (!/^RC-[0-9]{4}-[0-9]{2}$/.test(c.rate_card_code)) throw new Error(`${where}: rate_card_code must be RC-YYYY-NN`);
    if (!isDate(c.valid_from)) throw new Error(`${where}: valid_from must be YYYY-MM-DD`);
    if (n === 0 ? c.source !== 'tariff_seed_file' || 'delta' in c : !nonEmptyString(c.delta) || 'source' in c) {
      throw new Error(`${where}: the first card has source "tariff_seed_file", every later card a "delta" file`);
    }
    if (n > 0 && !(c.valid_from > doc.rate_cards[n - 1].valid_from)) throw new Error(`${where}: valid_from must be after the previous card's`);
  });
  return doc.rate_cards;
}
function validateGuidelinesFile(doc, file) {
  checkKeys(file, doc, ['guidelines', 'override_rules'], []);
  if (!isObject(doc.override_rules)) throw new Error(`${file}: "override_rules" must be an object of named rule sets`);
  if (!Array.isArray(doc.guidelines) || doc.guidelines.length === 0) throw new Error(`${file}: "guidelines" must be a non-empty array`);
  doc.guidelines.forEach((g, n) => {
    const where = `${file} guidelines[${n}]`;
    checkKeys(where, g, ['guideline_code', 'valid_from', 'valid_to', 'source_reference', 'override_rules', 'disclosure_rules'], []);
    if (!isDate(g.valid_from) || !(g.valid_to === null || isDate(g.valid_to))) throw new Error(`${where}: valid_from / valid_to must be YYYY-MM-DD (valid_to may be null)`);
    if (!Array.isArray(doc.override_rules[g.override_rules])) throw new Error(`${where}: override_rules "${g.override_rules}" is not a rule set of the file`);
    if (!Array.isArray(g.disclosure_rules)) throw new Error(`${where}: disclosure_rules must be an array`);
    g.disclosure_rules.forEach((d, i) => checkKeys(`${where} disclosure_rules[${i}]`, d,
      ['vehicle_class_code', 'premium_line_code', 'disclosure_section_code', 'disclosure_section_label', 'sort_order', 'is_mandatory', 'is_option_form_required'], []));
  });
  for (const [name, rules] of Object.entries(doc.override_rules)) {
    if (!Array.isArray(rules)) throw new Error(`${file}: override_rules.${name} must be an array`);
    rules.forEach((r, i) => checkKeys(`${file} override_rules.${name}[${i}]`, r,
      ['vehicle_class_code', 'target_kind', 'target_key', 'mutability', 'min_value', 'max_value', 'rule_note'], []));
  }
  return doc;
}

// Decimal strings at their column scale (doc 09 §2: values are loaded unchanged, so they must already be exact).
const SCALES = { rate_percent: 3, component_amount: 2, lower_bound: 3, upper_bound: 3, parameter_value: 3 };
function checkScales(where, content) {
  for (const [t, rows] of Object.entries(content)) {
    for (const r of rows) for (const [f, sc] of Object.entries(SCALES)) {
      if (f in r && r[f] !== null && !new RegExp(`^\\d+\\.\\d{${sc}}$`).test(r[f])) throw new Error(`${where} ${SEED_MAP[t].from}: ${f}=${r[f]} is not a decimal string with ${sc} decimals`);
    }
  }
}

// ---------------------------------------------------------------- runner
const client = new pg.Client({ connectionString: url });
const report = [];

async function unit(name, fn) {
  try {
    await client.query('begin');
    await client.query("select set_config('app.actor_kind', 'system', true)");
    await client.query('set local search_path = pg_catalog, public');
    if ((await client.query("select current_user <> 'calc_migrator' as sw")).rows[0].sw) await client.query('set local role calc_migrator');
    const result = await fn();
    await client.query('commit');
    report.push([name, result]);
    console.log(`${name.padEnd(30)} ${result}`);
  } catch (e) {
    await client.query('rollback').catch(() => {});
    console.log(`${name.padEnd(30)} FAILED`);
    e.message = `${name}: ${e.message}`;
    throw e;
  }
}

// catalog.vehicle_classes: created by migration 0003; verified against the reference list, never duplicated
async function vehicleClasses(seed) {
  const db = new Map((await client.query('select vehicle_class_code, vehicle_class_label from catalog.vehicle_classes')).rows.map((r) => [r.vehicle_class_code, r.vehicle_class_label]));
  const want = new Map(seed.vehicle_classes.map((v) => [v.code, v.label]));
  const problems = [];
  for (const [code, label] of want) {
    if (!db.has(code)) problems.push(`missing ${code}`);
    else if (db.get(code) !== label) problems.push(`label of ${code}: "${db.get(code)}" vs "${label}"`);
  }
  for (const code of db.keys()) if (!want.has(code)) problems.push(`extra ${code}`);
  if (problems.length) throw new Error(`vehicle_classes differ from the reference list: ${problems.join('; ')}`);
  return `unchanged (${db.size} verified)`;
}

async function insurers(list) {
  let created = 0;
  const drift = [];
  for (const i of list) {
    const r = await client.query(
      'insert into catalog.insurers (slug, insurer_name, lines_of_business, is_active) values ($1, $2, $3, $4) on conflict (slug) do nothing returning insurer_id',
      [i.slug, i.name, i.lines_of_business, i.is_active]);
    if (r.rowCount) { created++; continue; }
    const cur = (await client.query('select insurer_name, lines_of_business, is_active from catalog.insurers where slug = $1', [i.slug])).rows[0];
    if (cur.insurer_name !== i.name || cur.lines_of_business.join() !== i.lines_of_business.join() || cur.is_active !== i.is_active) drift.push(i.slug);
  }
  if (drift.length) return `drift: ${drift.length} of ${list.length} insurer(s) differ from the seed and were left as they are (${drift.join(', ')})${created ? `; created ${created}` : ''}`;
  return created ? `created ${created} of ${list.length}` : `unchanged (${list.length})`;
}

// two disabled users, no roles, no credentials: maker (created_by) and checker (approved_by) of the seeded cards
async function systemUsers(users) {
  let created = 0;
  const drift = [];
  for (const u of users) {
    const ex = (await client.query('select full_name, status from iam.users where lower(email_address) = lower($1)', [u.email])).rows[0];
    if (ex) {
      if (ex.full_name !== u.name || ex.status !== 'disabled') drift.push(u.email);
      continue;
    }
    await client.query("insert into iam.users (full_name, email_address, status) values ($1, $2, 'disabled')", [u.name, u.email]);
    created++;
  }
  if (drift.length) return `drift: ${drift.join(', ')} differ from the seed (name or not disabled) and were left as they are`;
  return created ? `created ${created} of ${users.length}` : `unchanged (${users.length})`;
}
async function makerAndChecker(users) {
  const ids = [];
  for (const u of users) {
    const r = (await client.query('select user_id from iam.users where lower(email_address) = lower($1)', [u.email])).rows[0];
    if (!r) throw new Error(`system user ${u.email} is missing (the iam.users unit runs first)`);
    ids.push(r.user_id);
  }
  return ids;
}

/** The decision for a stored card or guideline whose code already exists. Returns null to (re)build it. */
async function existingDecision({ kind, code, existing, checksum, storedChecksum, validFrom, validTo, closeRange }) {
  if (existing.status === 'draft') return null; // unfinished earlier import: rebuilt
  if (existing.checksum !== checksum) {
    throw new Error(`REFUSING: ${kind} ${code} is ${existing.status} (checksum ${existing.checksum.slice(0, 12)}) and the seed input now hashes to ${checksum.slice(0, 12)}. A ${existing.status} ${kind} is immutable: ship the change as a new one.`);
  }
  if (storedChecksum !== existing.checksum) throw new Error(`${kind} ${code}: stored content no longer matches its checksum (${storedChecksum.slice(0, 12)} vs ${existing.checksum.slice(0, 12)})`);
  const have = parseRange(existing.vd);
  if (have.validFrom === validFrom && have.validTo === validTo) return `unchanged (${existing.status}, ${checksum.slice(0, 12)}, ${existing.vd})`;
  // the one date change the guard triggers allow on a published row: closing an open-ended range at the same start
  if (existing.status === 'published' && have.validFrom === validFrom && have.validTo === null && validTo !== null) {
    await closeRange(toRange(validFrom, validTo));
    return `updated (closed ${existing.vd} -> ${toRange(validFrom, validTo)})`;
  }
  throw new Error(`REFUSING: ${kind} ${code} is ${existing.status} for ${existing.vd} and the seed now says ${toRange(validFrom, validTo)}; only closing an open-ended range is allowed.`);
}

async function rateCard(input, users) {
  const { code, validFrom, validTo, content, checksum, sourceReference } = input;
  const existing = (await client.query('select rate_card_id, status, checksum, valid_during::text vd from tariff.cards where rate_card_code = $1 for update', [code])).rows[0];
  if (existing) {
    const stored = existing.status === 'draft' ? null : parseCard(core, { rateCardCode: code, ...parseRange(existing.vd) }, await readCard(client, existing.rate_card_id)).checksum;
    const decision = await existingDecision({
      kind: 'rate card', code, existing, checksum, storedChecksum: stored, validFrom, validTo,
      closeRange: (range) => client.query('update tariff.cards set valid_during = $2::daterange where rate_card_id = $1', [existing.rate_card_id, range]),
    });
    if (decision !== null) return decision;
    await client.query('delete from tariff.cards where rate_card_id = $1', [existing.rate_card_id]);
  }

  const [maker, checker] = await makerAndChecker(users);
  const range = toRange(validFrom, validTo);
  const rateCardId = (await client.query(
    'insert into tariff.cards (rate_card_code, valid_during, source_reference, created_by_user_id) values ($1, $2::daterange, $3, $4) returning rate_card_id',
    [code, range, sourceReference, maker])).rows[0].rate_card_id;
  for (const [t, rows] of Object.entries(content)) {
    if (rows.length === 0) continue;
    await client.query(`insert into tariff.${t} (rate_card_id, ${COLS[t].join(', ')}) select $1::uuid, x.* from jsonb_to_recordset($2::jsonb) as x(${recordset(t)})`, [rateCardId, JSON.stringify(rows)]);
  }
  // draft -> structural checks on the stored rows (CC-03 parse, CC-11 rules, checksum = input) -> validated -> published
  const res = await runChecks(client, core, code, { expectedChecksum: checksum });
  if (res.errors.length) throw new Error(`rate card ${code} failed validation (${res.errors.length} errors):\n  ${res.errors.slice(0, 40).join('\n  ')}`);
  await client.query("update tariff.cards set status = 'validated', checksum = $2 where rate_card_id = $1", [rateCardId, checksum]);
  await client.query("update tariff.cards set status = 'published', approved_by_user_id = $2 where rate_card_id = $1", [rateCardId, checker]);
  return `created ${code} published ${range}, ${checksum.slice(0, 12)}; ${JSON.stringify(res.counts)}; ${res.warnings.length} warnings, ${res.review.length} review-required cells${res.previous ? `, ${res.diff.length} cells differ from ${res.previous}` : ''}`;
}

const FIELD_TYPES = {
  bands: { vehicle_class_code: 'text', band_kind: 'text', band_code: 'text', lower_bound: 'numeric', upper_bound: 'numeric' },
  own_damage_rates: { vehicle_class_code: 'text', registration_zone: 'text', powertrain: 'text', tariff_subclass: 'text', vehicle_age_slab: 'text', band_code: 'text', rate_percent: 'numeric', is_review_required: 'boolean' },
  third_party_amounts: { vehicle_class_code: 'text', premium_component: 'text', powertrain: 'text', tariff_subclass: 'text', band_code: 'text', tenure_years: 'smallint', component_amount: 'numeric', is_review_required: 'boolean' },
  parameters: { vehicle_class_code: 'text', parameter_key: 'text', parameter_value: 'numeric', value_unit: 'text' },
  tax_rules: { vehicle_class_code: 'text', premium_line_code: 'text', tax_group_code: 'text', rate_percent: 'numeric' },
};
const recordset = (t) => Object.entries(FIELD_TYPES[t]).map(([c, ty]) => `${c} ${ty}`).join(', ');

/** Every card of the timeline, fully computed (content, CC-03 parse, checksum) before anything is written. */
async function rateCardInputs(seed, timeline) {
  const m = seed._meta;
  if (`RC-${m.tariff_year}` !== timeline[0].rate_card_code) throw new Error(`rate-cards.json: first card ${timeline[0].rate_card_code} is not RC-${m.tariff_year} of ${path.basename(tariffFile)}`);
  const base = normaliseSeed(seed);
  for (const [t, rows] of Object.entries(base)) {
    const expected = m.counts?.[SEED_MAP[t].from];
    if (rows.length !== expected) throw new Error(`${path.basename(tariffFile)} ${SEED_MAP[t].from}: ${rows.length} rows, _meta.counts says ${expected}`);
  }
  const inputs = [];
  let content = base;
  for (const [n, entry] of timeline.entries()) {
    const code = entry.rate_card_code;
    const validTo = timeline[n + 1]?.valid_from ?? null;
    let sourceReference = path.relative(repoRoot, tariffFile);
    if (entry.delta) {
      const file = path.join(seedsDir, entry.delta);
      const delta = await readJson(file);
      if (delta.rate_card_code !== code) throw new Error(`${entry.delta}: rate_card_code ${delta.rate_card_code} is not ${code}`);
      if (delta.base !== timeline[n - 1].rate_card_code) throw new Error(`${entry.delta}: base ${delta.base} is not the previous card ${timeline[n - 1].rate_card_code}`);
      content = applyDelta(content, delta, entry.delta);
      sourceReference = `${delta.source_reference ?? ''} = ${timeline[n - 1].rate_card_code} + apps/api/db/seeds/${entry.delta}`.trim();
    }
    checkScales(code, content);
    const { checksum } = parseCard(core, { rateCardCode: code, validFrom: entry.valid_from, validTo }, content);
    inputs.push({ code, validFrom: entry.valid_from, validTo, content, checksum, sourceReference });
  }
  return inputs;
}

// ---------------------------------------------------------------- guideline cards
function toGuidelineDocument(header, overrideRules, disclosureRules) {
  return {
    guidelineCode: header.guidelineCode,
    validFrom: header.validFrom,
    validTo: header.validTo ?? null,
    checksum: '-', // (confirm) placeholder while hashing; CC-04 canonicalise does not include it
    overrideRules: overrideRules.map((r) => ({
      vehicleClass: r.vehicle_class_code, targetKind: r.target_kind, targetKey: r.target_key, mutability: r.mutability,
      min: r.min_value, max: r.max_value, note: r.rule_note,
    })),
    disclosureRules: disclosureRules.map((d) => ({
      vehicleClass: d.vehicle_class_code, premiumLineCode: d.premium_line_code, sectionCode: d.disclosure_section_code,
      sectionLabel: d.disclosure_section_label, sortOrder: d.sort_order, isMandatory: d.is_mandatory, isOptionFormRequired: d.is_option_form_required,
    })),
  };
}
const guidelineChecksum = (g) => sha256(core.canonicaliseGuideline(g));

async function readGuideline(guidelineId, header) {
  const o = (await client.query('select vehicle_class_code, target_kind, target_key, mutability, min_value, max_value, rule_note from tariff.guideline_override_rules where guideline_id = $1', [guidelineId])).rows;
  const d = (await client.query('select vehicle_class_code, premium_line_code, disclosure_section_code, disclosure_section_label, sort_order, is_mandatory, is_option_form_required from tariff.guideline_disclosure_rules where guideline_id = $1', [guidelineId])).rows;
  return core.parseGuideline(toGuidelineDocument(header, o, d));
}

function guidelineInputs(doc) {
  return doc.guidelines.map((g) => {
    const header = { guidelineCode: g.guideline_code, validFrom: g.valid_from, validTo: g.valid_to };
    const overrideRules = doc.override_rules[g.override_rules];
    const parsed = core.parseGuideline(toGuidelineDocument(header, overrideRules, g.disclosure_rules));
    const v = core.validateGuideline(parsed);
    const errors = v.findings.filter((f) => f.severity === 'error');
    if (errors.length) throw new Error(`guideline ${g.guideline_code} fails CC-11:\n  ${errors.map((f) => `[${f.rule}] ${f.key}: ${f.message}`).join('\n  ')}`);
    return { ...header, sourceReference: g.source_reference, overrideRules, disclosureRules: g.disclosure_rules, checksum: guidelineChecksum(parsed) };
  });
}

async function guidelineCard(g, users) {
  const existing = (await client.query('select guideline_id, status, checksum, valid_during::text vd from tariff.guideline_cards where guideline_code = $1 for update', [g.guidelineCode])).rows[0];
  if (existing) {
    const stored = existing.status === 'draft' ? null : guidelineChecksum(await readGuideline(existing.guideline_id, { guidelineCode: g.guidelineCode, ...parseRange(existing.vd) }));
    const decision = await existingDecision({
      kind: 'guideline card', code: g.guidelineCode, existing, checksum: g.checksum, storedChecksum: stored, validFrom: g.validFrom, validTo: g.validTo,
      closeRange: (range) => client.query('update tariff.guideline_cards set valid_during = $2::daterange where guideline_id = $1', [existing.guideline_id, range]),
    });
    if (decision !== null) return decision;
    await client.query('delete from tariff.guideline_cards where guideline_id = $1', [existing.guideline_id]);
  }
  const [maker, checker] = await makerAndChecker(users);
  const range = toRange(g.validFrom, g.validTo);
  const gid = (await client.query(
    'insert into tariff.guideline_cards (guideline_code, valid_during, source_reference, created_by_user_id) values ($1, $2::daterange, $3, $4) returning guideline_id',
    [g.guidelineCode, range, g.sourceReference, maker])).rows[0].guideline_id;
  for (const r of g.overrideRules) {
    await client.query(
      'insert into tariff.guideline_override_rules (guideline_id, vehicle_class_code, target_kind, target_key, mutability, min_value, max_value, rule_note) values ($1, $2, $3, $4, $5, $6, $7, $8)',
      [gid, r.vehicle_class_code, r.target_kind, r.target_key, r.mutability, r.min_value, r.max_value, r.rule_note]);
  }
  for (const d of g.disclosureRules) {
    await client.query(
      'insert into tariff.guideline_disclosure_rules (guideline_id, vehicle_class_code, premium_line_code, disclosure_section_code, disclosure_section_label, sort_order, is_mandatory, is_option_form_required) values ($1, $2, $3, $4, $5, $6, $7, $8)',
      [gid, d.vehicle_class_code, d.premium_line_code, d.disclosure_section_code, d.disclosure_section_label, d.sort_order, d.is_mandatory, d.is_option_form_required]);
  }
  // draft -> CC-11 on the stored rows, checksum of the stored rows = input -> validated -> published
  const stored = await readGuideline(gid, { guidelineCode: g.guidelineCode, validFrom: g.validFrom, validTo: g.validTo });
  const v = core.validateGuideline(stored);
  const errors = v.findings.filter((f) => f.severity === 'error');
  if (errors.length) throw new Error(`guideline ${g.guidelineCode} failed validation:\n  ${errors.map((f) => `[${f.rule}] ${f.key}: ${f.message}`).join('\n  ')}`);
  const storedChecksum = guidelineChecksum(stored);
  if (storedChecksum !== g.checksum) throw new Error(`guideline ${g.guidelineCode}: stored rows hash to ${storedChecksum.slice(0, 12)}, the seed input to ${g.checksum.slice(0, 12)}`);
  await client.query("update tariff.guideline_cards set status = 'validated', checksum = $2 where guideline_id = $1", [gid, g.checksum]);
  await client.query("update tariff.guideline_cards set status = 'published', approved_by_user_id = $2 where guideline_id = $1", [gid, checker]);
  const warnings = v.findings.length - errors.length;
  return `created ${g.guidelineCode} published ${range}, ${g.checksum.slice(0, 12)}; ${g.overrideRules.length} override and ${g.disclosureRules.length} disclosure rules${warnings ? `; ${warnings} warnings` : ''}`;
}

// ---------------------------------------------------------------- main
async function main() {
  // every seed file is read, shape-checked and (cards, guidelines) parsed and hashed before anything is written
  const seed = await readJson(tariffFile);
  const insurerList = validateInsurers(await readJson(path.join(seedsDir, 'insurers.json')), 'insurers.json');
  const users = validateSystemUsers(await readJson(path.join(seedsDir, 'system-users.json')), 'system-users.json');
  const timeline = validateTimeline(await readJson(path.join(seedsDir, 'rate-cards.json')), 'rate-cards.json');
  const guidelines = guidelineInputs(validateGuidelinesFile(await readJson(path.join(seedsDir, 'guidelines.json')), 'guidelines.json'));
  const cards = await rateCardInputs(seed, timeline);

  await client.connect();
  await client.query('select pg_advisory_lock($1)', [727_001_002]);
  await unit('catalog.vehicle_classes', () => vehicleClasses(seed));
  await unit('catalog.insurers', () => insurers(insurerList));
  await unit('iam.users (system)', () => systemUsers(users));
  for (const c of cards) await unit(`tariff.cards ${c.code}`, () => rateCard(c, users));
  for (const g of guidelines) await unit(`tariff.guideline_cards ${g.guidelineCode}`, () => guidelineCard(g, users));
  const drifted = report.filter(([, r]) => r.startsWith('drift'));
  const changed = report.filter(([, r]) => !r.startsWith('unchanged') && !r.startsWith('drift'));
  if (drifted.length) {
    console.log(`done: ${drifted.length} unit(s) in DRIFT (${drifted.map(([n]) => n).join(', ')}); the database differs from the seed input and was not changed`);
    process.exitCode = 1;
  } else console.log(changed.length ? `done: ${changed.length} unit(s) changed` : 'done: all units unchanged');
}

main()
  .catch((e) => {
    console.error(`db:seed: ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => client.end().catch(() => {}));
