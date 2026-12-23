// OPS-09 check: the telemetry configuration of deploy/telemetry against doc 20 §8 (specs/20 "## 13", OPS-09).
//
// - every alert names its runbook, the runbook exists and names the alert back; no runbook is orphaned
// - the alerts of doc 20 §8 are all there, with the thresholds the specs give
// - every metric a rule or a panel reads is in metrics.tsv, and each catalogue row is backed by its source:
//   an AP-15 metric is rendered by metrics.ts, a collector metric comes from a receiver in the metrics pipeline
// - the collector redacts in every pipeline and takes every export destination from the environment
// - the dashboard is valid JSON with unique panel ids and covers every catalogued metric
// - the profile S checks (uptime, backup age, disk) name their runbooks
//
// The YAML files are read line by line: they are kept in a plain block style for this reason, and no YAML
// parser is a dependency of the repository.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..");
const read = (file) => readFileSync(path.join(here, file), "utf8");

// ------------------------------------------------------------------------------------------- readers

/** The rows of metrics.tsv as { name, type, source, origin, measures }. */
function catalogue() {
  const lines = read("metrics.tsv").split("\n").filter((line) => line.trim() !== "" && !line.startsWith("#"));
  const [header, ...rows] = lines;
  assert.deepEqual(header.split("\t"), ["name", "type", "source", "origin", "measures"]);
  return rows.map((line) => {
    const cells = line.split("\t");
    assert.equal(cells.length, 5, `metrics.tsv: five tab-separated cells in ${JSON.stringify(line)}`);
    const [name, type, source, origin, measures] = cells;
    return { name, type, source, origin, measures };
  });
}

/** The alerts of alerts.yml as { name, group, expr, for, severity, summary, runbook }. */
function alerts() {
  const out = [];
  let group;
  let current;
  let folding = false;
  for (const line of read("alerts.yml").split("\n")) {
    if (/^\s*#/.test(line) || line.trim() === "") continue;
    const groupMatch = /^ {2}- name: (\S+)$/.exec(line);
    if (groupMatch) {
      group = groupMatch[1];
      continue;
    }
    const alertMatch = /^ {6}- alert: (\S+)$/.exec(line);
    if (alertMatch) {
      current = { name: alertMatch[1], group, expr: "", for: undefined, severity: undefined, summary: undefined, runbook: undefined };
      out.push(current);
      folding = false;
      continue;
    }
    if (current === undefined) continue;
    if (folding && /^ {10}\S/.test(line)) {
      current.expr += ` ${line.trim()}`;
      continue;
    }
    folding = false;
    let match;
    if ((match = /^ {8}expr: (.*)$/.exec(line))) {
      if (match[1] === ">-") folding = true;
      else current.expr = match[1];
    } else if ((match = /^ {8}for: (\S+)$/.exec(line))) current.for = match[1];
    else if ((match = /^ {10}severity: (\S+)$/.exec(line))) current.severity = match[1];
    else if ((match = /^ {10}summary: "(.+)"$/.exec(line))) current.summary = match[1];
    else if ((match = /^ {10}runbook_url: (\S+)$/.exec(line))) current.runbook = match[1];
  }
  return out;
}

/** The second-level keys of each top-level section of collector.yaml, and the pipelines of `service`. */
function collector() {
  const sections = {};
  const pipelines = {};
  let top;
  let inPipelines = false;
  let pipeline;
  for (const line of read("collector.yaml").split("\n")) {
    if (/^\s*#/.test(line) || line.trim() === "") continue;
    let match;
    if ((match = /^([a-z_]+):/.exec(line))) {
      top = match[1];
      sections[top] = sections[top] ?? [];
      inPipelines = false;
      continue;
    }
    if ((match = /^ {2}([A-Za-z0-9_/.-]+):/.exec(line))) {
      sections[top].push(match[1]);
      inPipelines = top === "service" && match[1] === "pipelines";
      continue;
    }
    if (!inPipelines) continue;
    if ((match = /^ {4}([a-z/]+):\s*$/.exec(line))) {
      pipeline = match[1];
      pipelines[pipeline] = {};
    } else if ((match = /^ {6}(receivers|processors|exporters): \[(.*)\]$/.exec(line))) {
      pipelines[pipeline][match[1]] = match[2].split(",").map((name) => name.trim()).filter(Boolean);
    }
  }
  return { sections, pipelines };
}

function dashboard() {
  return JSON.parse(read("dashboards/calc-v2-overview.json"));
}

/** Every PromQL expression of the dashboard. */
function dashboardExprs() {
  return dashboard().panels.flatMap((panel) => (panel.targets ?? []).map((target) => target.expr));
}

// Metric names are recognised by their prefix: the app's, and those of the three collector receivers used.
const METRIC = /\b(?:calc|system|httpcheck|file)_[a-z0-9_]+\b/g;
const HISTOGRAM_SERIES = /_(?:bucket|sum|count)$/;

/** The metric names one PromQL expression reads, histogram series folded to the histogram. */
function metricsOf(expr, byName) {
  const bare = expr
    .replace(/"(?:[^"\\]|\\.)*"/g, '""') // label values
    .replace(/\{[^}]*\}/g, "") // label matchers
    .replace(/\b(?:by|without)\s*\([^)]*\)/g, ""); // grouping labels
  const names = new Set();
  for (const [token] of bare.matchAll(METRIC)) {
    const base = token.replace(HISTOGRAM_SERIES, "");
    names.add(base !== token && byName.get(base)?.type === "histogram" ? base : token);
  }
  return names;
}

const runbookFiles = () => readdirSync(path.join(here, "runbooks")).filter((file) => file.endsWith(".md"));

// --------------------------------------------------------------------------------------------- tests

test("every alert has a severity, a summary and a runbook that exists and names the alert", () => {
  const list = alerts();
  assert.ok(list.length > 0, "alerts.yml has alerts");
  const names = new Set();
  for (const alert of list) {
    assert.ok(!names.has(alert.name), `alert ${alert.name} is defined once`);
    names.add(alert.name);
    assert.ok(alert.expr.length > 0, `${alert.name}: expr`);
    assert.ok(["page", "ticket"].includes(alert.severity), `${alert.name}: severity page or ticket, got ${alert.severity}`);
    assert.ok(alert.summary, `${alert.name}: summary`);
    assert.match(alert.runbook ?? "", /^deploy\/telemetry\/runbooks\/[a-z0-9-]+\.md$/, `${alert.name}: runbook_url`);
    const file = path.join(root, alert.runbook);
    assert.ok(existsSync(file), `${alert.name}: runbook ${alert.runbook} exists`);
    assert.ok(readFileSync(file, "utf8").includes(`\`${alert.name}\``), `${alert.runbook} names the alert ${alert.name}`);
  }
});

test("every runbook is used by an alert or by the profile S checks", () => {
  const used = new Set(alerts().map((alert) => path.basename(alert.runbook)));
  const sChecks = read("s-checks.sh");
  for (const file of runbookFiles()) {
    assert.ok(used.has(file) || sChecks.includes(`runbooks/${file}`), `runbooks/${file} is referenced`);
    assert.match(readFileSync(path.join(here, "runbooks", file), "utf8"), /^# Runbook: .+\n/, `runbooks/${file} starts with its title`);
  }
});

test("the alerts of doc 20 §8 are present with the thresholds the specs give", () => {
  const byName = new Map(alerts().map((alert) => [alert.name, alert]));
  // name → fragments the expression must contain (doc 20 §8; doc 08 §5 for the SLO figures)
  const required = {
    CalcErrorRateHigh: ['status_class="5xx"', "> 0.005"],
    CalcCalculateLatencyHigh: ["calc_calculate_duration_seconds_bucket", "0.95", "> 0.15"],
    CalcQueueAgeDefault: ['queue_group="default"', "> 300"],
    CalcQueueAgeRender: ['queue_group="render"', "> 900"],
    CalcPdfRenderLatencyHigh: ["calc_pdf_render_duration_seconds_bucket", "0.95", "> 5"],
    CalcDeadLetters: ['calc_queue_depth{queue=~".+\\\\.dead"}', "> 0"],
    CalcReplicationLag: ["calc_pg_replication_lag_seconds", "> 60"],
    CalcStandbyMissing: ["max(calc_pg_standbys_streaming) < max(calc_pg_standbys_expected)", "absent(calc_pg_standbys_streaming)"],
    CalcDbPoolExhausted: ["calc_db_pool_waiting", "> 0"],
    CalcDiskUsageHigh: ["system_filesystem_utilization_ratio", "> 0.8"],
    CalcCertificateExpiring: ["httpcheck_tls_cert_remaining_seconds", "< 14 * 86400"],
    CalcBackupStale: ['file_name="last-success"', "> 26 * 3600"],
    CalcLoginFailureSpike: ['event="login_failure"'],
    CalcRefreshReuseSpike: ['event="refresh_reuse_detected"'],
    CalcPasskeyCloneSuspected: ['event="passkey_clone_suspected"'],
    CalcDown: ['max(httpcheck_status{http_status_class="2xx"}) < 1', 'absent(httpcheck_status{http_status_class="2xx"})'],
  };
  for (const [name, fragments] of Object.entries(required)) {
    const alert = byName.get(name);
    assert.ok(alert, `alert ${name} exists`);
    for (const fragment of fragments) assert.ok(alert.expr.includes(fragment), `${name}: expr contains ${fragment}: ${alert.expr}`);
  }
});

test("every metric a rule or a panel reads is catalogued", () => {
  const rows = catalogue();
  const byName = new Map(rows.map((row) => [row.name, row]));
  assert.equal(byName.size, rows.length, "metrics.tsv names each metric once");
  const exprs = [...alerts().map((alert) => [`alert ${alert.name}`, alert.expr]), ...dashboardExprs().map((expr) => ["dashboard", expr])];
  for (const [where, expr] of exprs) {
    const names = metricsOf(expr, byName);
    assert.ok(names.size > 0, `${where}: reads a metric: ${expr}`);
    for (const name of names) assert.ok(byName.has(name), `${where}: ${name} is in metrics.tsv`);
  }
});

test("each catalogued metric is backed by its source", () => {
  const metricsTs = readFileSync(path.join(root, "apps/api/src/platform/observability/metrics.ts"), "utf8");
  const { sections, pipelines } = collector();
  const collectorText = read("collector.yaml");
  for (const row of catalogue()) {
    assert.ok(["counter", "gauge", "histogram"].includes(row.type), `${row.name}: type ${row.type}`);
    assert.ok(row.measures.length > 0, `${row.name}: what it measures`);
    if (row.type === "counter") assert.match(row.name, /_total$/, `${row.name}: a counter ends in _total`);
    switch (row.source) {
      case "ap-15":
        assert.equal(row.origin, "-");
        assert.ok(metricsTs.includes(`# TYPE ${row.name} ${row.type}`), `${row.name}: rendered by AP-15 metrics.ts as a ${row.type}`);
        break;
      case "pending":
        assert.match(row.origin, /^[A-Z]+-\d+$/, `${row.name}: the unit asked to export it`);
        assert.ok(!metricsTs.includes(`# TYPE ${row.name} `), `${row.name}: AP-15 renders it now, mark it ap-15`);
        break;
      case "collector": {
        const [receiver, otelName] = row.origin.split(":");
        assert.ok(otelName, `${row.name}: origin is receiver:metric`);
        assert.ok(sections.receivers.includes(receiver), `${row.name}: receiver ${receiver} is configured`);
        assert.ok(pipelines.metrics.receivers.includes(receiver), `${row.name}: receiver ${receiver} is in the metrics pipeline`);
        if (receiver.startsWith("sqlquery")) assert.ok(collectorText.includes(`metric_name: ${otelName}`), `${row.name}: sqlquery defines ${otelName}`);
        break;
      }
      default:
        assert.fail(`${row.name}: unknown source ${row.source}`);
    }
  }
});

test("the collector redacts in every pipeline and takes every destination from the environment", () => {
  const { sections, pipelines } = collector();
  assert.deepEqual(Object.keys(pipelines).sort(), ["logs", "metrics", "traces"]);
  for (const [name, pipeline] of Object.entries(pipelines)) {
    for (const kind of ["receivers", "processors", "exporters"]) {
      assert.ok((pipeline[kind] ?? []).length > 0, `pipeline ${name}: ${kind}`);
      for (const component of pipeline[kind]) assert.ok(sections[kind].includes(component), `pipeline ${name}: ${component} is defined under ${kind}`);
    }
    assert.ok(pipeline.processors.some((processor) => /redact/.test(processor)), `pipeline ${name}: has a redaction processor`);
    assert.equal(pipeline.processors.at(-1), "batch", `pipeline ${name}: batch is last`);
    assert.equal(pipeline.processors[0], "memory_limiter", `pipeline ${name}: memory_limiter is first`);
  }
  for (const line of read("collector.yaml").split("\n")) {
    const match = /^\s+(?:endpoint|logs_endpoint|traces_endpoint|datasource): (\S+)$/.exec(line);
    if (match && !/^(?:127\.0\.0\.1|0\.0\.0\.0):\d+$/.test(match[1])) assert.match(match[1], /^\$\{env:[A-Z_]+\}/, `destination from the environment: ${line.trim()}`);
  }
});

test("the dashboard is valid and shows every catalogued metric", () => {
  const board = dashboard();
  assert.equal(board.uid, "calc-v2-overview");
  const ids = board.panels.map((panel) => panel.id);
  assert.equal(new Set(ids).size, ids.length, "panel ids are unique");
  for (const panel of board.panels) {
    assert.ok(panel.title, `panel ${panel.id}: title`);
    assert.ok(panel.gridPos, `panel ${panel.id}: gridPos`);
    if (panel.type === "row") continue;
    assert.equal(panel.datasource?.uid, "${datasource}", `panel ${panel.id}: the datasource variable`);
    assert.ok((panel.targets ?? []).length > 0, `panel ${panel.id}: targets`);
    for (const target of panel.targets) assert.ok(target.refId && target.expr, `panel ${panel.id}: refId and expr`);
  }
  const byName = new Map(catalogue().map((row) => [row.name, row]));
  const shown = new Set(dashboardExprs().flatMap((expr) => [...metricsOf(expr, byName)]));
  for (const name of byName.keys()) assert.ok(shown.has(name), `the dashboard shows ${name}`);
});

test("the profile S checks cover uptime, backup age and disk, each naming its runbook", () => {
  const script = read("s-checks.sh");
  for (const runbook of ["uptime.md", "backup-age.md", "disk-usage.md"]) {
    assert.ok(script.includes(`runbooks/${runbook}`), `s-checks.sh names runbooks/${runbook}`);
    assert.ok(existsSync(path.join(here, "runbooks", runbook)), `runbooks/${runbook} exists`);
  }
  assert.ok(script.includes("/readyz"), "uptime through /readyz");
  assert.ok(script.includes("26 * 3600"), "backup older than 26 hours");
  assert.ok(script.includes("<= 80"), "disk over 80%");
  assert.ok(script.includes("ALERT_WEBHOOK_URL"), "one channel");
});

// The redaction patterns of collector.yaml, per pipeline, as JavaScript regular expressions. The patterns are
// RE2 in OTTL string literals or YAML double-quoted strings; both escape \ and " the same way. The RE2 used
// here (classes, \b, \s, alternation, a leading (?i)) means the same in JavaScript.
function redactionPatterns() {
  const text = read("collector.yaml");
  const unquote = (literal) => literal.replace(/\\(["\\])/g, "$1");
  const compile = (source) => (source.startsWith("(?i)") ? new RegExp(source.slice(4), "gi") : new RegExp(source, "g"));
  const QUOTED = '"((?:[^"\\\\]|\\\\.)*)"';
  const section = (name) => {
    const start = text.indexOf(`\n  ${name}:\n`);
    assert.ok(start >= 0, `collector.yaml defines ${name}`);
    const rest = text.slice(start + 1);
    const end = rest.slice(1).search(/\n {2}\S/);
    return end < 0 ? rest : rest.slice(0, end + 1);
  };
  const logs = [...section("transform/redact-logs").matchAll(new RegExp(`replace_pattern\\(body, ${QUOTED},`, "g"))].map((m) => compile(unquote(m[1])));
  const metrics = [...section("transform/redact-metrics").matchAll(new RegExp(`replace_all_patterns\\(attributes, "value", ${QUOTED},`, "g"))].map((m) => compile(unquote(m[1])));
  const traces = [...section("redaction/traces").matchAll(new RegExp(`^ {6}- ${QUOTED}$`, "gm"))].map((m) => compile(unquote(m[1])));
  return { logs, metrics, traces };
}

const redact = (patterns, value) => patterns.reduce((out, pattern) => out.replace(pattern, "[X]"), value);

test("every pipeline masks mobile numbers in every form, PAN, codes, bearer tokens and e-mail addresses", () => {
  // sample → the fragments that must not survive
  const samples = [
    ["mobile +919876543210", ["9876543210", "98765"]],
    ["919876543210", ["9876543210"]],
    ["09876543210", ["9876543210"]],
    ["9876543210", ["9876543210"]],
    ["+91 98765 43210", ["98765", "43210"]],
    ["+91-98765-43210", ["98765", "43210"]],
    ["https://sms.example/send?mobiles=%2B919876543210&message=x", ["9876543210"]],
    ["mobiles=+919876543210&sender=CALC", ["9876543210"]],
    ["to=%209876543210", ["9876543210"]],
    ['DETAIL: Key (mobile)=(+919876543210) already exists.', ["9876543210"]],
    ["pan ABCDE1234F", ["ABCDE1234F"]],
    ['{"otp":"482913"}', ["482913"]],
    ['{"code": 482913}', ["482913"]],
    ["code=482913", ["482913"]],
    ["Authorization: Bearer eyJhbGciOi.eyJzdWIi.sig-_x", ["eyJhbGciOi"]],
    ["mail a.person+x@example.co.in", ["a.person", "example.co.in"]],
  ];
  const pipelines = redactionPatterns();
  for (const [name, patterns] of Object.entries(pipelines)) {
    assert.ok(patterns.length >= 5, `pipeline ${name}: the five redaction patterns`);
    for (const [sample, secrets] of samples) {
      const masked = redact(patterns, sample);
      for (const secret of secrets) assert.ok(!masked.includes(secret), `pipeline ${name}: ${JSON.stringify(sample)} masked, got ${JSON.stringify(masked)}`);
    }
    // Not personal data: kept, so the telemetry stays useful.
    for (const kept of ["status 200 in 152 ms", "queue pdf.render.dead depth 3", "request 123456789012 done"]) {
      assert.equal(redact(patterns, kept), kept, `pipeline ${name}: ${JSON.stringify(kept)} is kept`);
    }
  }
});

test("AP-08 reports the depth of the dead-letter queues the dead-letter alert reads", () => {
  const jobs = readFileSync(path.join(root, "apps/api/src/platform/jobs/index.ts"), "utf8");
  const body = /async function reportDepth\(\)[\s\S]*?\n {2}\}\n/.exec(jobs)?.[0] ?? "";
  assert.ok(body.includes("getQueues"), "reportDepth reads the queues");
  assert.ok(body.includes("deadLetter"), "reportDepth includes each queue's dead-letter queue");
});
