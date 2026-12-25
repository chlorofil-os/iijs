// OPS-11 check: the database operations of deploy/db against doc 20 §5 and §10 (specs/20 "## 13", OPS-11).
//
// - the connections budget (budget.sh) holds for each profile and names every rule a setting breaks
// - PgBouncer and Patroni get the configuration doc 20 §5 asks for (start scripts with --print)
// - the start checks: a PostgreSQL 16 volume and a fenced node are refused; the role follows db-topology.env
// - failover.sh, against a stand-in for docker: refuses what it must, prints a plan, fences before it promotes
// - profile-setup.sh moves an installation's settings to M or L and checks the budget
// - one major version everywhere: PostgreSQL 18 in the images and in both workflow files
//
// Scripts run with bash in a scratch folder; nothing here starts a container.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const deploy = path.dirname(here);
const root = path.dirname(deploy);
const read = (file) => readFileSync(path.join(root, file), "utf8");

function scratch(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), "ops11-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Runs a script or a bash snippet; returns status, stdout and stderr, never throws. */
function sh(args, env = {}, cwd = root) {
  const result = spawnSync("bash", args, { cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME ?? "/tmp", ...env } });
  return { status: result.status, out: result.stdout, err: result.stderr };
}
const lib = (call, env = {}) => sh(["-c", `set -euo pipefail; . "$1"; ${call}`, "lib", path.join(here, "lib.sh")], env);

// ------------------------------------------------------------------------------------------- budget

function budgetOf(dir, files) {
  const paths = files.map((text, index) => {
    const file = path.join(dir, `${index}.env`);
    writeFileSync(file, text);
    return file;
  });
  return sh([path.join(here, "budget.sh"), ...paths]);
}

for (const profile of ["s", "m", "l"]) {
  test(`the connections budget of profile ${profile.toUpperCase()} holds`, () => {
    const result = sh([path.join(here, "budget.sh"), `deploy/profiles/${profile}.env.example`, `deploy/profiles/${profile}.db.env.example`]);
    assert.equal(result.status, 0, result.err + result.out);
    assert.match(result.out, /budget: ok/);
  });
}

test("the budget counts calc_app, calc_readonly and pg-boss against the pooler limit and max_connections", () => scratch((dir) => {
  const m = read("deploy/profiles/m.db.env.example");
  assert.match(budgetOf(dir, ["DATABASE_POOL_MAX=10\n", m]).out, /processes 4: calc_app 56 \(pool 10 \+ pg-boss 4 each\), calc_readonly 40/);
  const small = budgetOf(dir, ["DATABASE_POOL_MAX=10\n", m, "PGBOUNCER_APP_POOL=55\n"]);
  assert.equal(small.status, 1);
  assert.match(small.err, /calc_app needs 56 connections, more than the pooler limit PGBOUNCER_APP_POOL=55/);
  // The limits and the direct connections stay strictly under max_connections: 60 + 40 + 10 = 110.
  assert.equal(budgetOf(dir, ["DATABASE_POOL_MAX=10\n", m, "POSTGRES_MAX_CONNECTIONS=111\n"]).status, 0);
  const tight = budgetOf(dir, ["DATABASE_POOL_MAX=10\n", m, "POSTGRES_MAX_CONNECTIONS=110\n"]);
  assert.equal(tight.status, 1);
  assert.match(tight.err, /\(110\) must stay under max_connections=110/);
}));

test("the budget without a pooler counts every connection of every process", () => scratch((dir) => {
  const s = read("deploy/profiles/s.db.env.example");
  const broken = budgetOf(dir, ["DATABASE_POOL_MAX=40\n", s]);
  assert.equal(broken.status, 1);
  assert.match(broken.err, /the processes and the direct connections \(178\) must stay under max_connections=100/);
}));

test("the budget refuses a missing or malformed number", () => scratch((dir) => {
  const result = budgetOf(dir, ["DATABASE_POOL_MAX=ten\nWEB_PROCESSES=1\nWORKER_PROCESSES=0\nDIRECT_CONNECTIONS=10\n"]);
  assert.equal(result.status, 1);
  assert.match(result.err, /DATABASE_POOL_MAX must be a whole number above zero \(is ten\)/);
  assert.match(result.err, /WORKER_PROCESSES must be a whole number above zero \(is 0\)/);
}));

test("the budget's pg-boss pool is the one the server opens", () => {
  const code = read("apps/api/src/platform/jobs/index.ts").match(/const POOL_MAX = (\d+);/)?.[1];
  assert.equal(read("deploy/db/budget.sh").match(/^JOBS_POOL_MAX=(\d+)$/m)?.[1], code);
});

// ------------------------------------------------------------------------------------------- PgBouncer, Patroni

const POOLER = { PGBOUNCER_APP_POOL: "60", PGBOUNCER_READONLY_POOL: "40", CALC_APP_PASSWORD: "app-pw", CALC_READONLY_PASSWORD: 'ro"pw' };

test("PgBouncer runs in transaction mode with prepared statements, on the primary and the standby of the topology", () => {
  const { status, out, err } = sh([path.join(here, "pgbouncer-start.sh"), "--print"], { ...POOLER, DB_PRIMARY: "db2", DB_STANDBY: "db" });
  assert.equal(status, 0, err);
  assert.match(out, /^pool_mode = transaction$/m);
  assert.match(out, /^max_prepared_statements = 200$/m);
  assert.match(out, /^calc = host=db2 port=5432 dbname=calc pool_size=60 max_db_connections=60$/m);
  assert.match(out, /^calc_ro = host=db port=5432 dbname=calc pool_size=40 max_db_connections=40$/m);
  assert.match(out, /^auth_type = scram-sha-256$/m);
  assert.match(out, /^"calc_readonly" "ro""pw"$/m);
});

test("PgBouncer sends the reports to the primary when there is no standby, and needs its settings", () => {
  assert.match(sh([path.join(here, "pgbouncer-start.sh"), "--print"], { ...POOLER, DB_PRIMARY: "db2", DB_STANDBY: "" }).out, /^calc_ro = host=db2 /m);
  const missing = sh([path.join(here, "pgbouncer-start.sh"), "--print"], { ...POOLER, DB_PRIMARY: "db", CALC_APP_PASSWORD: "" });
  assert.notEqual(missing.status, 0);
  assert.match(missing.err, /CALC_APP_PASSWORD/);
});

test("Patroni runs synchronous and strict, with the read replica never synchronous and never the leader", () => {
  const env = { PATRONI_NAME: "patroni3", PATRONI_ETCD_HOSTS: "etcd1:2379,etcd2:2379,etcd3:2379", POSTGRES_PASSWORD: "pw", REPLICATION_PASSWORD: "rpw",
    PATRONI_NOSYNC: "true", PATRONI_NOFAILOVER: "true", POSTGRES_MAX_CONNECTIONS: "200" };
  const { status, out, err } = sh([path.join(here, "patroni-start.sh"), "--print"], env);
  assert.equal(status, 0, err);
  for (const line of ["synchronous_mode: true", "synchronous_mode_strict: true", "synchronous_node_count: 1", "nosync: true", "nofailover: true",
    "max_connections: 200", "data_dir: /var/lib/postgresql/18/docker", "bin_dir: /usr/lib/postgresql/18/bin", "archive_command: pgbackrest --stanza=calc archive-push %p",
    "hosts: etcd1:2379,etcd2:2379,etcd3:2379", "connect_address: patroni3:5432"]) {
    assert.ok(out.split("\n").some((text) => text.trim() === line), `patroni.yml lacks ${line}`);
  }
  assert.match(sh([path.join(here, "patroni-start.sh"), "--print"], { ...env, PATRONI_NOSYNC: "", PATRONI_NOFAILOVER: "" }).out, /nosync: false/);
});

test("HAProxy sends writes to the node Patroni says leads and the reports to the replica", () => {
  const cfg = read("deploy/db/haproxy.cfg");
  assert.match(cfg, /listen primary_direct\n  bind :5432\n  option httpchk GET \/primary/);
  assert.match(cfg, /listen primary_pooled\n  bind :6432\n  option httpchk GET \/primary/);
  assert.match(cfg, /listen reports\n  bind :6433\n  option httpchk GET \/replica\n  http-check expect status 200\n  server pgbouncer3 /);
});

// ------------------------------------------------------------------------------------------- start checks

test("a PostgreSQL 16 volume and a fenced node are refused; an 18 or an empty one starts", () => scratch((dir) => {
  writeFileSync(path.join(dir, "PG_VERSION"), "16\n");
  const old = lib(`check_layout "${dir}"`);
  assert.equal(old.status, 1);
  assert.match(old.err, /holds a PostgreSQL 16 cluster; run deploy\/db\/upgrade-major.sh first/);
  rmSync(path.join(dir, "PG_VERSION"));
  assert.equal(lib(`check_layout "${dir}"`).status, 0);
  mkdirSync(path.join(dir, "18", "docker"), { recursive: true });
  writeFileSync(path.join(dir, "18", "docker", "PG_VERSION"), "18\n");
  assert.equal(lib(`check_layout "${dir}"`).status, 0);
  writeFileSync(path.join(dir, "FENCED"), "fenced 2026-12-25T10:00:00Z by failover.sh\n");
  assert.match(lib(`check_layout "${dir}"`).err, /was fenced by a failover \(fenced 2026-12-25T10:00:00Z by failover.sh\)/);
}));

test("the role of a node follows the topology, and each standby has its slot", () => scratch((dir) => {
  assert.equal(lib("db_role db db").out, "primary\n");
  assert.equal(lib("db_role db2 db").out, "standby\n");
  assert.equal(lib("slot_name db2").out, "standby_db2\n");
  assert.equal(lib(`other_node db; other_node db2`).out, "db2\ndb\n");
  assert.equal(lib("other_node patroni1").status, 1);
  assert.equal(lib(`topology_value "${dir}" DB_PRIMARY db`).out, "db\n");
  writeFileSync(path.join(dir, "db-topology.env"), "DB_PRIMARY=db2\nDB_STANDBY=\n");
  assert.equal(lib(`topology_value "${dir}" DB_PRIMARY db`).out, "db2\n");
  assert.equal(lib(`compose_files /d s; compose_files /d m`).out, "-f\n/d/compose.yml\n-f\n/d/compose.yml\n-f\n/d/compose.m.yml\n");
  assert.equal(lib("compose_files /d x").status, 1);
}));

// ------------------------------------------------------------------------------------------- failover

/** A docker stand-in: logs every call, answers the queries failover.sh asks, remembers a promotion. */
const FAKE_DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE_DIR/calls"
args=("$@"); svc=
for i in "\${!args[@]}"; do [[ \${args[$i]} == -u && \${args[$((i+1))]:-} == postgres ]] && svc=\${args[$((i+2))]:-}; done
case "$*" in
  *"pg_promote"*) touch "$FAKE_DIR/promoted"; echo t ;;
  *"select pg_is_in_recovery()"*)
    if [[ $svc == "$FAKE_STANDBY" ]]; then [[ -e $FAKE_DIR/promoted ]] && echo f || echo "\${FAKE_RECOVERY:-t}"; else echo f; fi ;;
  *"pg_last_xact_replay_timestamp"*) echo "2 s behind the last commit it saw" ;;
  *"select 1"*) [[ -n \${FAKE_PRIMARY_UP:-} ]] && echo 1 || exit 2 ;;
esac
exit 0
`;

function installation(dir, extra = "") {
  const env = path.join(dir, "env");
  mkdirSync(env);
  writeFileSync(path.join(env, "stack.env"), `STACK_NAME=calc-v2\nBACKUP_DIR=${dir}/backup\nDB_PROFILE=m\n${extra}`);
  writeFileSync(path.join(env, "release"), "a".repeat(40) + "\n");
  writeFileSync(path.join(env, "migrate.env"), "MIGRATE_DATABASE_URL=postgresql://postgres:pw@db:5432/calc\n");
  writeFileSync(path.join(env, "db-topology.env"), "DB_PRIMARY=db\nDB_STANDBY=db2\n");
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "docker"), FAKE_DOCKER);
  chmodSync(path.join(bin, "docker"), 0o755);
  return { env, run: (args, more = {}) => sh([path.join(here, "failover.sh"), env, ...args], { PATH: `${bin}:${process.env.PATH}`, FAKE_DIR: dir, FAKE_STANDBY: "db2", ...more }) };
}
const calls = (dir) => (existsSync(path.join(dir, "calls")) ? readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n") : []);

test("failover.sh takes an env dir and only --dry-run and --yes", () => scratch((dir) => {
  assert.equal(sh([path.join(here, "failover.sh")]).status, 2);
  const { run } = installation(dir);
  assert.equal(run(["--now"]).status, 2);
}));

test("failover.sh is for profile M only", () => scratch((dir) => {
  const { run } = installation(dir, "DB_PROFILE=l\n");
  const result = run(["--yes"]);
  assert.equal(result.status, 1);
  assert.match(result.err, /for profile M; L fails over by itself \(Patroni\)/);
}));

test("failover.sh refuses when the standby is not a running standby, and changes nothing without --yes", () => scratch((dir) => {
  const { run, env } = installation(dir);
  const down = run(["--yes"], { FAKE_RECOVERY: "f" });
  assert.equal(down.status, 1);
  assert.match(down.err, /db2 is not a running standby/);
  const asked = run([]);
  assert.equal(asked.status, 1);
  assert.match(asked.err, /give --yes/);
  assert.ok(!calls(dir).some((call) => /stop|pg_promote|up -d/.test(call)));
  assert.equal(readFileSync(path.join(env, "db-topology.env"), "utf8"), "DB_PRIMARY=db\nDB_STANDBY=db2\n");
}));

test("failover.sh --dry-run prints the plan and changes nothing", () => scratch((dir) => {
  const { run, env } = installation(dir);
  const plan = run(["--dry-run"]);
  assert.equal(plan.status, 0, plan.err);
  assert.match(plan.out, /standby replay: 2 s behind the last commit it saw/);
  assert.match(plan.out, /\+ compose stop -t 30 db\n/);
  assert.match(plan.out, /\+ sql db2 select pg_promote\(true, 60\)/);
  assert.match(plan.out, /DB_PRIMARY=db2\nDB_STANDBY=\nDB_FENCED=db/);
  assert.ok(!calls(dir).some((call) => /stop|pg_promote|up -d/.test(call)));
  assert.equal(readFileSync(path.join(env, "migrate.env"), "utf8"), "MIGRATE_DATABASE_URL=postgresql://postgres:pw@db:5432/calc\n");
}));

test("failover.sh fences the primary before it promotes the standby, then repoints the migrator and PgBouncer", () => scratch((dir) => {
  const { run, env } = installation(dir);
  const done = run(["--yes"], { FAKE_PRIMARY_UP: "1" });
  assert.equal(done.status, 0, done.err);
  assert.match(done.err, /db still answers; it is fenced now/);
  const log = calls(dir);
  const at = (pattern) => log.findIndex((call) => pattern.test(call));
  const steps = [at(/ stop -t 30 db$/), at(/ run --rm --no-deps -T --entrypoint sh db -c .*FENCED/), at(/exec -T -u postgres db2 .*pg_promote/), at(/up -d --force-recreate --no-deps pgbouncer$/)];
  assert.ok(steps.every((index) => index >= 0), log.join("\n"));
  assert.deepEqual([...steps].sort((a, b) => a - b), steps);
  assert.ok(log.every((call) => call.startsWith("compose -f ") && call.includes("compose.m.yml")));
  assert.equal(readFileSync(path.join(env, "db-topology.env"), "utf8"), "DB_PRIMARY=db2\nDB_STANDBY=\nDB_FENCED=db\n");
  assert.equal(readFileSync(path.join(env, "migrate.env"), "utf8"), "MIGRATE_DATABASE_URL=postgresql://postgres:pw@db2:5432/calc\n");
}));

// ------------------------------------------------------------------------------------------- profile-setup

function initEnv(dir) {
  const env = path.join(dir, "env");
  mkdirSync(env);
  writeFileSync(path.join(env, "stack.env"), "STACK_NAME=calc-v2\n");
  writeFileSync(path.join(env, "db.env"), "POSTGRES_PASSWORD=super\nPOSTGRES_DB=calc\nPGBACKREST_REPO1_CIPHER_PASS=cipher\n");
  writeFileSync(path.join(env, "migrate.env"), "MIGRATE_DATABASE_URL=postgresql://postgres:super@db:5432/calc\nCALC_APP_PASSWORD=app\nCALC_READONLY_PASSWORD=ro\n");
  writeFileSync(path.join(env, "app.env"), "DATABASE_URL=postgresql://calc_app:app@db:5432/calc\nDATABASE_READONLY_URL=postgresql://calc_readonly:ro@db:5432/calc\nDATABASE_POOL_MAX=10\n");
  return env;
}

test("profile-setup.sh moves an installation to profile M: the pooler, the topology, the budget", () => scratch((dir) => {
  const env = initEnv(dir);
  const result = sh([path.join(here, "profile-setup.sh"), env, "m"]);
  assert.equal(result.status, 0, result.err + result.out);
  assert.match(result.out, /budget: ok/);
  const file = (name) => readFileSync(path.join(env, name), "utf8");
  assert.match(file("stack.env"), /^DB_PROFILE=m$/m);
  assert.match(file("app.env"), /^DATABASE_URL=postgresql:\/\/calc_app:app@pgbouncer:6432\/calc$/m);
  assert.match(file("app.env"), /^DATABASE_READONLY_URL=postgresql:\/\/calc_readonly:ro@pgbouncer:6432\/calc_ro$/m);
  assert.match(file("pooler.env"), /^CALC_APP_PASSWORD=app$/m);
  assert.match(file("db.env"), /^REPLICATION_PASSWORD=[0-9a-f]{48}$/m);
  assert.match(file("db.env"), /^POSTGRES_PASSWORD=super$/m);
  assert.equal(file("db-topology.env"), "DB_PRIMARY=db\nDB_STANDBY=db2\n");
  assert.match(result.out, /to fill in: db.env PGBACKREST_REPO1_S3_BUCKET/);
  const again = sh([path.join(here, "profile-setup.sh"), env, "m"]);
  assert.equal(again.status, 0, again.err);
  assert.equal(file("db.env").match(/^REPLICATION_PASSWORD=/gm)?.length, 1);
}));

test("profile-setup.sh points profile L at HAProxy and refuses a change of profile", () => scratch((dir) => {
  const env = initEnv(dir);
  assert.equal(sh([path.join(here, "profile-setup.sh"), env, "l"]).status, 0);
  assert.match(readFileSync(path.join(env, "app.env"), "utf8"), /@db:6432\/calc\nDATABASE_READONLY_URL=postgresql:\/\/calc_readonly:ro@db:6433\/calc_ro\n/);
  assert.ok(!existsSync(path.join(env, "db-topology.env")));
  const other = sh([path.join(here, "profile-setup.sh"), env, "m"]);
  assert.equal(other.status, 1);
  assert.match(other.err, /the installation is profile l/);
  assert.equal(sh([path.join(here, "profile-setup.sh"), env, "x"]).status, 2);
}));

test("upgrade-major.sh moves profile S only, and --dry-run prints its steps", () => scratch((dir) => {
  const env = initEnv(dir);
  const plan = sh([path.join(here, "upgrade-major.sh"), env, "--dry-run"]);
  assert.equal(plan.status, 0, plan.err);
  assert.match(plan.out, /\+ docker run -d --name calc-v2-pg16 -v calc-v2_pgdata:\/var\/lib\/postgresql\/data .* postgres:16/);
  assert.match(plan.out, /\+ compose exec -T -u postgres db pgbackrest --stanza=calc stanza-upgrade/);
  writeFileSync(path.join(env, "stack.env"), "STACK_NAME=calc-v2\nDB_PROFILE=m\n");
  assert.match(sh([path.join(here, "upgrade-major.sh"), env]).err, /moves profile S/);
}));

// ------------------------------------------------------------------------------------------- one version

test("PostgreSQL 18 in every image and both workflow files, PgBouncer 1.26, the 18 volume layout", () => {
  const dockerfile = read("deploy/db/Dockerfile");
  assert.equal(dockerfile.match(/^FROM postgres:(\S+)/gm)?.join(" "), "FROM postgres:18-trixie FROM postgres:18-trixie");
  assert.match(dockerfile, /'pgbouncer=1\.26\.\*'/);
  for (const workflow of [".github/workflows/check.yml", ".gitea/workflows/check.yml"]) {
    assert.deepEqual(read(workflow).match(/image: postgres:\S+/g), ["image: postgres:18"], workflow);
  }
  const compose = read("deploy/compose.yml");
  assert.match(compose, /image: calc-v2-db:18\n/);
  assert.match(compose, /- pgdata:\/var\/lib\/postgresql\n/);
  assert.match(read("deploy/db/pgbackrest.conf"), /^pg1-path=\/var\/lib\/postgresql\/18\/docker$/m);
  assert.doesNotMatch(read("deploy/backup/drill.sh"), /calc-v2-db:16|postgresql\/data/);
  assert.match(read("deploy/compose.l.yml"), /db: !override\n    image: haproxy:/);
});

// ------------------------------------------------------------------------------------------- what a release starts

test("a release starts the database services of the profile, never a fenced node", () => scratch((dir) => {
  assert.equal(lib(`db_services "${dir}" s`).out, "db\n");
  assert.equal(lib(`db_services "${dir}" m`).out, "db pgbouncer\n");
  writeFileSync(path.join(dir, "db-topology.env"), "DB_PRIMARY=db\nDB_STANDBY=db2\n");
  assert.equal(lib(`db_services "${dir}" m`).out, "db db2 pgbouncer\n");
  writeFileSync(path.join(dir, "db-topology.env"), "DB_PRIMARY=db2\nDB_STANDBY=\nDB_FENCED=db\n");
  assert.equal(lib(`db_services "${dir}" m`).out, "db2 pgbouncer\n");
  assert.equal(lib(`db_services "${dir}" l`).out, "etcd1 etcd2 etcd3 patroni1 patroni2 patroni3 pgbouncer1 pgbouncer2 pgbouncer3 db\n");
  // In M the app and the migrator wait for PgBouncer or nothing, not for `db`, which a failover fences.
  const m = read("deploy/compose.m.yml");
  assert.match(m, /  web:\n    depends_on: !override \{ pgbouncer: \{ condition: service_healthy \} \}/);
  assert.match(m, /  worker:\n    depends_on: !override \{ pgbouncer: \{ condition: service_healthy \} \}/);
  assert.match(m, /  migrate:\n    depends_on: !reset \{\}/);
}));

test("the budget of a release takes the profile's defaults, and the installation's settings win", () => scratch((dir) => {
  const check = (profile) => lib(`check_budget "${deploy}" "${dir}" ${profile}`);
  writeFileSync(path.join(dir, "app.env"), "DATABASE_POOL_MAX=10\n");
  assert.equal(check("s").status, 0, check("s").err);
  assert.equal(check("m").status, 0, check("m").err);
  writeFileSync(path.join(dir, "pooler.env"), "PGBOUNCER_APP_POOL=50\n");
  assert.equal(check("m").status, 1);
  assert.match(check("m").err, /PGBOUNCER_APP_POOL=50/);
}));
