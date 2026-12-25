// OPS-12 check: the release path of deploy/ against doc 20 §9 (specs/20 "## 13", OPS-12).
//
// - the release history (deploy/lib/releases.sh): what is recorded, which commit a rollback goes to, and that a
//   rollback goes only to a commit released here before
// - the order of a release: migrate, then the worker, then web, then the smoke check; a rollback runs no migration
// - the SBOM: deploy/sbom.mjs, which the image is built with, gives a CycloneDX document of the production packages
// - the smoke check prices a golden vector through the release's own command
// - signed images (deploy/lib/images.sh, OQ-93): the registry and key settings, the digest cosign verified, pulls by
//   digest only, deploy and rollback refusing an image that fails verification, publish signing with a key and
//   never the public log, the pinned cosign refusing a download that does not match its checksum
// - the database of the profile (OQ-92): deploy and rollback use its compose files and check the connections budget
//   after verification and before they start anything; deploy brings up the profile's database services and runs
//   stanza-create on the primary of the moment; smoke.sh and watch.sh use the same compose files, and watch.sh checks
//   the database services of the topology, never a fenced node
// - pdfprep (POL-04, OQ-95): built on the host with the database and edge images, started with clamd, its address
//   written by init-env.sh
//
// The scripts that drive Docker run against a stub `docker` and `cosign` on PATH that log their calls, in a scratch
// folder; nothing reaches a registry. The steps that need a running Docker are read as text.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { purlOf, sbomOf } from "./sbom.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");
/** The lines of a script that run something: comments and blank lines left out. */
const code = (file) => read(file).split("\n").filter((line) => line.trim() !== "" && !line.trim().startsWith("#")).join("\n");

/** Runs a function of releases.sh in `dir`; returns its stdout and exit status. */
function history(dir, call) {
  try {
    return { out: execFileSync("bash", ["-c", `set -euo pipefail; . "$1"; ${call}`, "releases", path.join(here, "lib/releases.sh")], { cwd: dir, encoding: "utf8" }), status: 0 };
  } catch (error) {
    return { out: String(error.stdout ?? ""), status: error.status };
  }
}

function scratch(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), "release-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

test("a release is recorded as the one running now and appended to the history", () => scratch((dir) => {
  assert.equal(history(dir, `record_release . ${A} deploy; record_release . ${B} deploy`).status, 0);
  assert.equal(readFileSync(path.join(dir, "release"), "utf8"), `${B}\n`);
  const lines = readFileSync(path.join(dir, "releases"), "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0], new RegExp(`^${A} \\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z deploy$`));
  assert.match(lines[1], new RegExp(`^${B} \\S+ deploy$`));
}));

test("a rollback goes to the release before the running one, and a second one further back", () => scratch((dir) => {
  history(dir, `record_release . ${A} deploy; record_release . ${B} deploy; record_release . ${C} deploy`);
  assert.deepEqual(history(dir, "previous_release ."), { out: `${B}\n`, status: 0 });
  // After going back to B, the next rollback goes to A, not to C, which was given up.
  history(dir, `record_release . ${B} rollback`);
  assert.deepEqual(history(dir, "previous_release ."), { out: `${A}\n`, status: 0 });
  history(dir, `record_release . ${A} rollback`);
  assert.equal(history(dir, "previous_release .").status, 1);
}));

test("an installation from before the history goes back to the commit it ran then", () => scratch((dir) => {
  writeFileSync(path.join(dir, "releases"), `${A} - deploy\n`);
  history(dir, `record_release . ${B} deploy`);
  assert.deepEqual(history(dir, "previous_release ."), { out: `${A}\n`, status: 0 });
}));

test("there is nothing to go back to before a second release", () => scratch((dir) => {
  assert.equal(history(dir, "previous_release .").status, 1);
  history(dir, `record_release . ${A} deploy`);
  assert.equal(history(dir, "previous_release .").status, 1);
}));

test("a rollback is taken only to a commit released here before", () => scratch((dir) => {
  writeFileSync(path.join(dir, "releases"), `${A} 2026-12-01T00:00:00Z deploy\n${B} 2026-12-02T00:00:00Z deploy\n`);
  assert.equal(history(dir, `was_released . ${A}`).status, 0);
  assert.equal(history(dir, `was_released . ${C}`).status, 1);
  assert.equal(history(dir, `was_released . ${A.slice(0, 12)}`).status, 1);
}));

test("a release migrates, then rolls the worker, then web, then runs the smoke check", () => {
  const deploy = code("deploy/deploy.sh");
  const at = (pattern) => {
    const index = deploy.search(pattern);
    assert.notEqual(index, -1, `deploy.sh: ${pattern}`);
    return index;
  };
  const steps = [at(/compose run --rm -T migrate/), at(/up -d --wait --wait-timeout 90 worker &&/), at(/up -d --wait --wait-timeout 90 web edge/), at(/\.\/smoke\.sh/), at(/record_release "\$ENV_DIR" "\$IMAGE_TAG" deploy/)];
  assert.deepEqual([...steps].sort((a, b) => a - b), steps);
  assert.match(deploy, /refused: uncommitted changes/);
});

test("a rollback runs no migration and records itself", () => {
  const rollback = code("deploy/rollback.sh");
  assert.doesNotMatch(rollback, /migrate/);
  assert.match(rollback, /was_released "\$ENV_DIR" "\$target"/);
  assert.match(rollback, /\.\/smoke\.sh "\$ENV_DIR"/);
  assert.match(rollback, /record_release "\$ENV_DIR" "\$IMAGE_TAG" rollback/);
});

test("the smoke check prices a golden vector with the release's own command", () => {
  assert.match(code("deploy/smoke.sh"), /node apps\/api\/dist\/smoke-calc\.mjs/);
  assert.match(read("apps/api/scripts/build.mjs"), /src\/smoke-calc\.ts/);
});

test("every image carries the SBOM made by the command tested here, and a release keeps it", () => {
  const dockerfile = read("Dockerfile");
  assert.match(dockerfile, /COPY deploy\/sbom\.mjs \/sbom\.mjs\nRUN node \/sbom\.mjs package-lock\.json > \/sbom\.cdx\.json/);
  assert.match(dockerfile, /COPY --from=build \/sbom\.cdx\.json sbom\.cdx\.json/);
  assert.match(code("deploy/deploy.sh"), /\/app\/sbom\.cdx\.json > "\$ENV_DIR\/sbom\/\$IMAGE_TAG\.cdx\.json"/);
});

test("the SBOM lists the production packages of the lockfile, not the development tools", () => {
  const sbom = JSON.parse(execFileSync(process.execPath, [path.join(here, "sbom.mjs"), path.join(root, "package-lock.json")], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
  assert.equal(sbom.bomFormat, "CycloneDX");
  assert.equal(sbom.specVersion, "1.5");
  const names = new Set(sbom.components.map((component) => component.name));
  for (const runtime of ["fastify", "kysely", "react", "zod", "pg-boss"]) assert.ok(names.has(runtime), `SBOM lacks ${runtime}`);
  for (const tool of ["vitest", "eslint", "typescript"]) assert.ok(!names.has(tool), `SBOM holds the development tool ${tool}`);
  assert.ok(!names.has("@calc-v2/api"), "the repository's own workspaces are not packages of the SBOM");
  for (const component of sbom.components) {
    assert.equal(component.purl, purlOf(component.name, component.version));
    assert.equal(component["bom-ref"], component.purl);
  }
  assert.equal(new Set(sbom.components.map((component) => component.purl)).size, sbom.components.length);
});

test("an SBOM entry carries the package URL, the licence and the hash of the lockfile", () => {
  const integrity = `sha512-${Buffer.from("x".repeat(64)).toString("base64")}`;
  const lock = { name: "app", version: "1.0.0", lockfileVersion: 3, packages: {
    "": { name: "app", version: "1.0.0" },
    "apps/api": { name: "@calc-v2/api", version: "0.0.0" },
    "node_modules/@calc-v2/api": { resolved: "apps/api", link: true },
    "node_modules/@scope/lib": { version: "2.1.0", license: "MIT", integrity },
    "node_modules/tool": { version: "1.0.0", dev: true },
    "node_modules/opt": { version: "3.0.0", optional: true },
    "apps/api/node_modules/@scope/lib": { version: "2.1.0", license: "MIT", integrity },
  } };
  assert.deepEqual(sbomOf(lock).components, [
    { type: "library", "bom-ref": "pkg:npm/%40scope/lib@2.1.0", name: "@scope/lib", version: "2.1.0", purl: "pkg:npm/%40scope/lib@2.1.0",
      licenses: [{ expression: "MIT" }], hashes: [{ alg: "SHA-512", content: Buffer.from("x".repeat(64)).toString("hex") }], scope: "required" },
    { type: "library", "bom-ref": "pkg:npm/opt@3.0.0", name: "opt", version: "3.0.0", purl: "pkg:npm/opt@3.0.0", scope: "optional" },
  ]);
  assert.throws(() => sbomOf({ lockfileVersion: 1, dependencies: {} }), /version 2 or later/);
});

// --- Signed images (OQ-93) ---------------------------------------------------------------------------------------

const REGISTRY = "registry.example.internal/calc";
const DA = `sha256:${"1".repeat(64)}`;
const DR = `sha256:${"2".repeat(64)}`;
const DX = `sha256:${"9".repeat(64)}`;

/** A stub `cosign`: verify answers the digest SIGNED_<image> names (or the one asked for), as cosign v2 prints it. */
const stubCosign = `#!/usr/bin/env bash
echo "cosign $*" >> "$STUB_LOG"
ref=\${!#}; image=\${ref##*/}; image=\${image%%[:@]*}; var=SIGNED_\${image//-/_}
case $1 in
  verify)
    [[ \${STUB_VERIFY:-ok} == ok ]] || { echo "Error: no matching signatures" >&2; exit 1; }
    digest=\${!var:-}; [[ -n $digest || $ref != *@* ]] || digest=\${ref#*@}
    printf '[{"critical":{"identity":{"docker-reference":"%s"},"image":{"docker-manifest-digest":"%s"},"type":"cosign container image signature"},"optional":null}]\\n' "\${ref%%[:@]*}" "$digest" ;;
  verify-attestation)
    [[ \${STUB_ATTEST:-ok} == ok ]] || { echo "Error: none of the attestations matched the predicate type" >&2; exit 1; }
    echo '{"payloadType":"application/vnd.in-toto+json","payload":"e30="}' ;;
esac
`;

/** A stub `docker`: a tag names the id of the image it was given; an image by digest has the id id-<digest>. */
const stubDocker = `#!/usr/bin/env bash
echo "docker $*" >> "$STUB_LOG"
key() { printf '%s' "\${1//\\//_}"; }
case $1 in
  pull) exit \${STUB_PULL:-0} ;;
  tag) src=$2; [[ $src == *@* ]] && echo "id-\${src#*@}" > "$STUB_TAGS/$(key "$3")" ;;
  image)
    ref=\${!#}
    if [[ $* == *RepoDigests* ]]; then printf '%b' "\${STUB_REPO_DIGESTS:-}"
    elif [[ $ref == *@* ]]; then echo "id-\${ref#*@}"
    else cat "$STUB_TAGS/$(key "$ref")" 2>/dev/null || exit 1; fi ;;
  compose) [[ -z \${STUB_COMPOSE_FAIL:-} || $* != *"$STUB_COMPOSE_FAIL"* ]] || exit 1 ;;
  run | build | push | manifest) ;;
esac
`;

/** A scratch folder with the stubs on PATH; `run(args, env)` runs bash with them and returns status, stdout, stderr. */
function withStubs(fn) {
  scratch((dir) => {
    const bin = path.join(dir, "bin");
    const tags = path.join(dir, "tags");
    mkdirSync(bin);
    mkdirSync(tags);
    for (const [name, body] of [["cosign", stubCosign], ["docker", stubDocker]]) {
      writeFileSync(path.join(bin, name), body);
      chmodSync(path.join(bin, name), 0o755);
    }
    const key = path.join(dir, "cosign.pub");
    writeFileSync(key, "-----BEGIN PUBLIC KEY-----\nstub\n-----END PUBLIC KEY-----\n");
    const log = path.join(dir, "calls.log");
    writeFileSync(log, "");
    const run = (args, env = {}) => {
      const result = spawnSync("bash", args, { cwd: dir, encoding: "utf8", env: {
        PATH: `${bin}:${process.env.PATH}`, HOME: dir, STUB_LOG: log, STUB_TAGS: tags, COSIGN: "cosign",
        REGISTRY, COSIGN_PUBLIC_KEY: key, ...env } });
      return { status: result.status, out: result.stdout, err: result.stderr };
    };
    const images = (call, env) => run(["-c", `set -euo pipefail; . "$0"; . "$1"; ${call}`, path.join(here, "lib/releases.sh"), path.join(here, "lib/images.sh")], env);
    fn({ dir, run, images, key, calls: () => readFileSync(log, "utf8") });
  });
}

test("REGISTRY is a registry and a namespace, and the public key must be there", () => withStubs(({ images }) => {
  for (const good of ["registry.example.internal/calc", "registry.example.internal:3000/owner/calc-v2", "ghcr.io/owner"]) {
    assert.equal(images("need_registry", { REGISTRY: good }).status, 0, good);
  }
  for (const bad of ["", "registry.example.internal", "https://registry.example.internal/calc", "registry.example.internal/calc:latest", "registry.example.internal/Calc"]) {
    const result = images("need_registry", { REGISTRY: bad });
    assert.equal(result.status, 1, bad);
    assert.match(result.err, /refused: REGISTRY must be <host>\/<owner>/);
  }
  assert.equal(images("need_public_key").status, 0);
  assert.equal(images("need_public_key", { COSIGN_PUBLIC_KEY: "hashivault://release" }).status, 0);
  assert.match(images("need_public_key", { COSIGN_PUBLIC_KEY: "/nowhere/cosign.pub" }).err, /refused: COSIGN_PUBLIC_KEY/);
  assert.equal(images("need_public_key", { COSIGN_PUBLIC_KEY: "" }).status, 1);
}));

test("the verified digest is the single one cosign names", () => withStubs(({ images }) => {
  const sig = (digest) => `{"critical":{"image":{"docker-manifest-digest":"${digest}"}}}`;
  assert.deepEqual(images(`signed_digest <<<'[${sig(DA)},${sig(DA)}]'`), { status: 0, out: `${DA}\n`, err: "" });
  assert.equal(images(`signed_digest <<<'[${sig(DA)},${sig(DR)}]'`).status, 1);
  assert.equal(images(`signed_digest <<<'[]'`).status, 1);
  assert.equal(images(`signed_digest <<<'${sig("sha256:abc")}'`).status, 1);
}));

test("an image is pulled by its verified digest only, then named for compose", () => withStubs(({ images, key, calls }) => {
  const result = images(`pull_release ${A}`, { SIGNED_calc_v2_api: DA, SIGNED_calc_v2_api_render: DR });
  assert.equal(result.status, 0, result.err);
  assert.equal(result.out, `${DA} ${DR}\n`);
  const log = calls();
  assert.match(log, new RegExp(`^cosign verify --key ${key} --insecure-ignore-tlog=true ${REGISTRY}/calc-v2-api:${A}$`, "m"));
  assert.match(log, new RegExp(`^cosign verify-attestation --key ${key} --insecure-ignore-tlog=true --type cyclonedx ${REGISTRY}/calc-v2-api@${DA}$`, "m"));
  assert.match(log, new RegExp(`^docker pull -q ${REGISTRY}/calc-v2-api@${DA}$`, "m"));
  assert.match(log, new RegExp(`^docker pull -q ${REGISTRY}/calc-v2-api-render@${DR}$`, "m"));
  assert.match(log, new RegExp(`^docker tag ${REGISTRY}/calc-v2-api-render@${DR} calc-v2-api-render:${A}$`, "m"));
  assert.doesNotMatch(log, /^docker pull .*:[0-9a-f]{40}$/m, "never a pull by tag");
  assert.equal(images(`release_is_local ${A} ${DA} ${DR}`).status, 0);
  assert.equal(images(`release_is_local ${A} ${DR} ${DA}`).status, 1);
}));

test("an image without a valid signature or SBOM attestation is refused and never pulled", () => withStubs(({ images, calls }) => {
  let result = images(`pull_release ${A}`, { STUB_VERIFY: "fail" });
  assert.equal(result.status, 1);
  assert.match(result.err, new RegExp(`refused: ${REGISTRY}/calc-v2-api:${A} has no valid signature`));
  result = images(`pull_release ${A}`, { STUB_ATTEST: "fail", SIGNED_calc_v2_api: DA });
  assert.equal(result.status, 1);
  assert.match(result.err, /has no valid CycloneDX SBOM attestation/);
  assert.doesNotMatch(calls(), /^docker /m);
}));

test("a recorded digest is verified as itself: a signature for another digest is refused", () => withStubs(({ images, calls }) => {
  const result = images(`pull_release ${A} ${DA} ${DR}`, { SIGNED_calc_v2_api: DX });
  assert.equal(result.status, 1);
  assert.match(result.err, new RegExp(`refused: ${REGISTRY}/calc-v2-api@${DA} is signed as ${DX}`));
  assert.match(calls(), new RegExp(`^cosign verify .* ${REGISTRY}/calc-v2-api@${DA}$`, "m"));
  assert.doesNotMatch(calls(), /^docker /m);
}));

test("the history keeps the digests of a release, and a rollback finds them", () => scratch((dir) => {
  history(dir, `record_release . ${A} deploy ${DA} ${DR}; record_release . ${B} deploy`);
  const lines = readFileSync(path.join(dir, "releases"), "utf8").trim().split("\n");
  assert.match(lines[0], new RegExp(`^${A} \\S+Z deploy ${DA} ${DR}$`));
  assert.match(lines[1], new RegExp(`^${B} \\S+Z deploy$`));
  assert.deepEqual(history(dir, `release_digests . ${A}`), { out: `${DA} ${DR}\n`, status: 0 });
  assert.equal(history(dir, `release_digests . ${B}`).status, 1);
  assert.deepEqual(history(dir, "previous_release ."), { out: `${A}\n`, status: 0 });
  assert.equal(history(dir, `was_released . ${A}`).status, 0);
  // A newer release of the same commit wins; a line with something else in the digest fields is not taken.
  history(dir, `record_release . ${A} rollback ${DX} ${DX}`);
  writeFileSync(path.join(dir, "releases"), `${readFileSync(path.join(dir, "releases"), "utf8")}${A} 2026-12-25T00:00:00Z deploy sha256:short ${DR}\n`);
  assert.deepEqual(history(dir, `release_digests . ${A}`), { out: `${DX} ${DX}\n`, status: 0 });
  assert.notEqual(history(dir, `record_release . ${C} deploy ${DA}`).status, 0, "one digest alone is refused");
}));

test("the digest of a pushed image is the registry's, read from the local image", () => withStubs(({ images }) => {
  const repo = `${REGISTRY}/calc-v2-api`;
  assert.deepEqual(images(`pushed_digest ${repo} ${A}`, { STUB_REPO_DIGESTS: `other.example.internal/x@${DX}\\n${repo}@${DA}\\n` }), { status: 0, out: `${DA}\n`, err: "" });
  assert.equal(images(`pushed_digest ${repo} ${A}`, { STUB_REPO_DIGESTS: "" }).status, 1);
}));

/** An installation folder for deploy.sh and rollback.sh, with the settings of a signed release path. */
function installation(dir, key, releases) {
  const env = path.join(dir, "etc");
  mkdirSync(env);
  writeFileSync(path.join(env, "stack.env"), `REGISTRY=${REGISTRY}\nCOSIGN_PUBLIC_KEY=${key}\nBACKUP_DIR=${path.join(dir, "backups")}\n`);
  if (releases !== undefined) {
    writeFileSync(path.join(env, "releases"), releases);
    writeFileSync(path.join(env, "release"), `${releases.trim().split("\n").at(-1).split(" ")[0]}\n`);
  }
  return env;
}

test("deploy refuses an image that fails verification before anything runs", () => withStubs(({ dir, run, key, calls }) => {
  const env = installation(dir, key);
  for (const failure of [{ STUB_VERIFY: "fail" }, { STUB_ATTEST: "fail", SIGNED_calc_v2_api: DA }]) {
    const result = run([path.join(here, "deploy.sh"), env, "HEAD"], failure);
    assert.equal(result.status, 1, result.err);
    assert.match(result.err, /refused: .* has no valid/);
    assert.match(result.err, /FAILED: [0-9a-f]{12} has no verified image; nothing was changed/);
  }
  assert.doesNotMatch(calls(), /^docker (compose|run|pull|tag)/m);
  assert.ok(!existsSync(path.join(dir, "backups")));
  assert.ok(!existsSync(path.join(env, "releases")));
}));

test("deploy refuses without a registry or a public key", () => withStubs(({ dir, run, key, calls }) => {
  const env = installation(dir, key);
  writeFileSync(path.join(env, "stack.env"), `BACKUP_DIR=${path.join(dir, "backups")}\n`);
  const result = run([path.join(here, "deploy.sh"), env, "HEAD"], { REGISTRY: "", COSIGN_PUBLIC_KEY: "" });
  assert.equal(result.status, 1);
  assert.match(result.err, /refused: REGISTRY must be/);
  assert.equal(calls(), "");
}));

test("a rollback verifies the digests recorded for the older release, and refuses them when they fail", () => withStubs(({ dir, run, key, calls }) => {
  const env = installation(dir, key, `${A} 2026-12-01T00:00:00Z deploy ${DA} ${DR}\n${B} 2026-12-02T00:00:00Z deploy ${DX} ${DX}\n`);
  let result = run([path.join(here, "rollback.sh"), env], { SIGNED_calc_v2_api: DX });
  assert.equal(result.status, 1);
  assert.match(result.err, new RegExp(`refused: ${REGISTRY}/calc-v2-api@${DA} is signed as ${DX}`));
  result = run([path.join(here, "rollback.sh"), env], { STUB_PULL: "1" });
  assert.equal(result.status, 1);
  assert.match(result.err, /could not be pulled/);
  assert.match(calls(), new RegExp(`^cosign verify --key ${key} --insecure-ignore-tlog=true ${REGISTRY}/calc-v2-api@${DA}$`, "m"));
  assert.doesNotMatch(calls(), /^docker compose/m);
  assert.equal(readFileSync(path.join(env, "release"), "utf8"), `${B}\n`);
}));

test("deploy and rollback verify and pull before they run anything, and build nothing", () => {
  const deploy = code("deploy/deploy.sh");
  assert.ok(deploy.indexOf('pull_release "$IMAGE_TAG"') !== -1 && deploy.indexOf('pull_release "$IMAGE_TAG"') < deploy.indexOf("compose run --rm -T migrate"));
  assert.match(deploy, /record_release "\$ENV_DIR" "\$IMAGE_TAG" deploy \$digests/);
  const rollback = code("deploy/rollback.sh");
  assert.ok(rollback.indexOf('pull_release "$target" $recorded') < rollback.indexOf("compose up"));
  assert.match(rollback, /record_release "\$ENV_DIR" "\$IMAGE_TAG" rollback \$digests/);
  for (const script of [deploy, rollback]) {
    assert.doesNotMatch(script, /docker build|build_images/);
    assert.match(script, /need_registry; need_public_key/);
  }
  const images = code("deploy/lib/images.sh");
  assert.match(images, /docker pull -q "\$repo@\$digest"/);
  assert.doesNotMatch(images, /docker pull[^\n]*:\$/);
});

test("publish signs and attests each pushed digest with the key, never through the public log", () => {
  const publish = code("deploy/publish.sh");
  const cosignCalls = publish.split("\n").filter((line) => /cosign_run /.test(line));
  assert.deepEqual(cosignCalls.map((line) => line.trim().split(" ")[1]), ["sign", "attest"]);
  for (const line of cosignCalls) {
    assert.match(line, /--key "\$COSIGN_KEY" --tlog-upload=false /);
    assert.match(line, /"\$repo@\$digest"$/);
  }
  assert.match(publish, /--type cyclonedx --predicate "\$work\/\$name\.cdx\.json"/);
  assert.match(publish, /docker build -q --target "\$target" --build-arg "REVISION=\$commit" -t "\$repo:\$commit"/);
  assert.match(publish, /docker manifest inspect "\$REGISTRY\/\$name:\$commit"/);
  assert.match(publish, /refused: uncommitted changes/);
  for (const file of ["deploy/publish.sh", "deploy/deploy.sh", "deploy/rollback.sh", "deploy/lib/images.sh"]) {
    assert.doesNotMatch(code(file), /tlog-upload=true|identity-token|fulcio|rekor-url|--oidc/i, file);
  }
  const dockerfile = read("Dockerfile");
  for (const title of ["calc-v2-api", "calc-v2-api-render"]) {
    assert.match(dockerfile, new RegExp(`org\\.opencontainers\\.image\\.title="${title}" org\\.opencontainers\\.image\\.revision="\\$\\{REVISION\\}"`));
  }
});

test("publish refuses without the key settings, before it builds or pushes", () => withStubs(({ run, calls }) => {
  let result = run([path.join(here, "publish.sh"), "HEAD"], { COSIGN_PASSWORD: "x" });
  assert.equal(result.status, 1);
  assert.match(result.err, /refused: COSIGN_KEY/);
  result = run([path.join(here, "publish.sh"), "HEAD"], { COSIGN_KEY: "cosign.key" });
  assert.match(result.err, /refused: COSIGN_PASSWORD is not set/);
  assert.equal(calls(), "");
}));

/** Runs deploy/cosign.sh with a stub curl that serves `served` as the download, in a cache under `dir`. */
function pinnedCosign(dir, served, extraStubs = {}) {
  const bin = path.join(dir, "pin-bin");
  mkdirSync(bin, { recursive: true });
  const stubs = {
    curl: `#!/usr/bin/env bash\necho "curl $*" >> "${dir}/curl.log"\nwhile [[ $# -gt 0 ]]; do [[ $1 == -o ]] && { out=$2; shift; }; shift; done\nprintf '%s' "$SERVED" > "$out"\n`,
    ...extraStubs,
  };
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(path.join(bin, name), body);
    chmodSync(path.join(bin, name), 0o755);
  }
  const result = spawnSync("bash", [path.join(here, "cosign.sh"), "version"], { encoding: "utf8",
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, COSIGN_HOME: path.join(dir, "cache"), SERVED: served } });
  return { status: result.status, out: result.stdout, err: result.stderr };
}

test("the pinned cosign is fetched once, checked against its SHA-256, and a mismatch is deleted, never run", () => scratch((dir) => {
  const fake = "#!/bin/sh\necho fake-cosign \"$@\"\n";
  const cosignSh = read("deploy/cosign.sh");
  assert.match(cosignSh, /COSIGN_VERSION=2\.6\.6/);
  assert.match(cosignSh, /https:\/\/github\.com\/sigstore\/cosign\/releases\/download\/v\$\{COSIGN_VERSION\}\/cosign-linux-\$\{arch\}/);
  assert.equal((cosignSh.match(/sum=[0-9a-f]{64} /g) ?? []).length, 2);
  // A download that is not the pinned release.
  let result = pinnedCosign(dir, fake);
  assert.equal(result.status, 1);
  assert.match(result.err, /does not match its pinned SHA-256; it was deleted/);
  assert.doesNotMatch(result.out, /fake-cosign/);
  assert.deepEqual(readdirSync(path.join(dir, "cache", "v2.6.6")), []);
  // With the check passing (a stub sha256sum stands for a matching file), it is kept and run with the arguments.
  const pass = { sha256sum: "#!/bin/sh\ncat >/dev/null\nexit 0\n" };
  result = pinnedCosign(dir, fake, pass);
  assert.equal(result.status, 0, result.err);
  assert.equal(result.out, "fake-cosign version\n");
  assert.equal(readFileSync(path.join(dir, "curl.log"), "utf8").split("\n").filter(Boolean).length, 2);
  result = pinnedCosign(dir, fake, pass);
  assert.equal(result.out, "fake-cosign version\n");
  assert.equal(readFileSync(path.join(dir, "curl.log"), "utf8").split("\n").filter(Boolean).length, 2, "a good cached file is not fetched again");
  // A cached file that no longer matches is fetched again and, still not matching, deleted.
  rmSync(path.join(dir, "pin-bin", "sha256sum"));
  result = pinnedCosign(dir, fake);
  assert.equal(result.status, 1);
  assert.deepEqual(readdirSync(path.join(dir, "cache", "v2.6.6")), []);
}));

// --- The database of the profile (OPS-11, OQ-92) -----------------------------------------------------------------

const SIGNED = { SIGNED_calc_v2_api: DA, SIGNED_calc_v2_api_render: DR };

test("deploy and rollback refuse a broken connections budget after verification, before anything starts", () => withStubs(({ dir, run, key, calls }) => {
  const env = installation(dir, key, `${A} 2026-12-01T00:00:00Z deploy ${DA} ${DR}\n${B} 2026-12-02T00:00:00Z deploy ${DA} ${DR}\n`);
  writeFileSync(path.join(env, "app.env"), "DATABASE_POOL_MAX=40\n");
  for (const script of ["deploy.sh", "rollback.sh"]) {
    const result = run([path.join(here, script), env, ...(script === "deploy.sh" ? ["HEAD"] : [])], SIGNED);
    assert.equal(result.status, 1, `${script}: ${result.err}`);
    assert.match(result.err, /FAILED: the connections budget is broken \(deploy\/db\/budget\.sh\); nothing was changed/);
  }
  assert.match(calls(), /^cosign verify /m);
  assert.doesNotMatch(calls(), /^docker (compose|run)/m);
  assert.ok(!existsSync(path.join(dir, "backups")));
}));

test("a release in profile M starts the primary and standby of the topology and PgBouncer, and sets up the backup on the primary", () => withStubs(({ dir, run, key, calls }) => {
  const env = installation(dir, key);
  writeFileSync(path.join(env, "stack.env"), `${readFileSync(path.join(env, "stack.env"), "utf8")}DB_PROFILE=m\n`);
  writeFileSync(path.join(env, "app.env"), "DATABASE_POOL_MAX=10\n");
  // After a failover: db2 leads, db is fenced and in neither role.
  writeFileSync(path.join(env, "db-topology.env"), "DB_PRIMARY=db2\nDB_STANDBY=\nDB_FENCED=db\n");
  const result = run([path.join(here, "deploy.sh"), env, "HEAD"], { ...SIGNED, STUB_COMPOSE_FAIL: "worker" });
  assert.equal(result.status, 1);
  assert.match(result.err, /FAILED: [0-9a-f]{12} was not released/);
  const log = calls().split("\n").filter((line) => line.startsWith("docker compose"));
  const files = `docker compose -f ./compose.yml -f ./compose.m.yml`;
  assert.ok(log.length > 0 && log.every((line) => line.startsWith(`${files} `)), log.join("\n"));
  const at = (pattern) => log.findIndex((line) => pattern.test(line));
  const steps = [at(/ up -d --wait db2 pgbouncer$/), at(/ exec -T -u postgres db2 pgbackrest --stanza=calc stanza-create$/), at(/ run --rm -T migrate$/),
    at(/ exec -T -u postgres db2 psql -d calc /), at(/ up -d --wait --wait-timeout 90 worker$/)];
  assert.ok(steps.every((index) => index >= 0), log.join("\n"));
  assert.deepEqual([...steps].sort((a, b) => a - b), steps);
  assert.ok(!log.some((line) => / db( |$)/.test(line.slice(files.length))), "the fenced db is never started");
  assert.match(calls(), /^docker run --rm -v \S+ --entrypoint chown calc-v2-db:18 /m);
}));

test("deploy and rollback use the compose files of the profile, never compose.yml alone", () => {
  for (const file of ["deploy/deploy.sh", "deploy/rollback.sh"]) {
    const script = code(file);
    assert.match(script, /mapfile -t cfiles < <\(compose_files \. "\$(profile|\{DB_PROFILE:-s\})"\)/, file);
    assert.match(script, /compose\(\) \{ docker compose "\$\{cfiles\[@\]\}" "\$@"; \}/, file);
    assert.doesNotMatch(script, /-f compose\.yml|calc-v2-db:16/, file);
  }
});

// --- smoke.sh and watch.sh in every profile, pdfprep (OQ-92, OQ-95) ----------------------------------------------

/** An installation of profile M after a failover: db2 leads, db is fenced, no standby yet. */
function failedOver(dir, key) {
  const env = installation(dir, key, `${A} 2026-12-01T00:00:00Z deploy ${DA} ${DR}\n`);
  writeFileSync(path.join(env, "stack.env"), `${readFileSync(path.join(env, "stack.env"), "utf8")}DB_PROFILE=m\nHTTPS_PORT=443\n`);
  writeFileSync(path.join(env, "app.env"), "PUBLIC_ORIGIN=https://calc.example.internal\nDATABASE_POOL_MAX=10\n");
  writeFileSync(path.join(env, "edge.env"), "SITE_TLS=internal\n");
  writeFileSync(path.join(env, "db-topology.env"), "DB_PRIMARY=db2\nDB_STANDBY=\nDB_FENCED=db\n");
  // A stub curl: the app page and its settings, 401 for a request without a session, 200 for /readyz.
  writeFileSync(path.join(dir, "bin", "curl"), `#!/usr/bin/env bash
echo "curl $*" >> "$STUB_LOG"
if [[ $* == *-w* ]]; then [[ $* == */readyz* ]] && printf 200 || printf 401; else echo '<div id="root"></div> site_name'; fi
`);
  chmodSync(path.join(dir, "bin", "curl"), 0o755);
  return env;
}
const composeCalls = (log) => log.split("\n").filter((line) => line.startsWith("docker compose "));

test("smoke.sh runs its golden calculation in the web container of the profile's compose files", () => withStubs(({ dir, run, key, calls }) => {
  const env = failedOver(dir, key);
  const result = run([path.join(here, "smoke.sh"), env]);
  assert.equal(result.status, 0, result.err);
  assert.match(result.out, /smoke: ok/);
  const log = composeCalls(calls());
  assert.ok(log.length >= 2, calls());
  for (const line of log) assert.match(line, new RegExp(`^docker compose -f ${here}/compose\\.yml -f ${here}/compose\\.m\\.yml exec -T web `));
}));

test("watch.sh in profile M after a failover checks the new primary and PgBouncer, never the fenced db, and says the standby is missing", () => withStubs(({ dir, run, key, calls }) => {
  const env = failedOver(dir, key);
  mkdirSync(path.join(dir, "backups"));
  writeFileSync(path.join(dir, "backups", "last-success"), `${Math.floor(Date.now() / 1000)}\n`);
  const result = run([path.join(here, "watch.sh"), env]);
  const log = composeCalls(calls());
  assert.ok(log.every((line) => line.startsWith("docker compose -f ./compose.yml -f ./compose.m.yml ")), log.join("\n"));
  const checked = log.flatMap((line) => line.match(/ ps -aq (\S+)$/)?.slice(1) ?? []);
  assert.deepEqual(checked, ["edge", "web", "worker", "clamd", "pdfprep", "db2", "pgbouncer"]);
  assert.ok(log.some((line) => / exec -T -u postgres db2 psql -d calc /.test(line)), log.join("\n"));
  assert.ok(!log.some((line) => / (ps -aq|exec -T -u postgres) db( |$)/.test(line)), "the fenced db is never checked");
  assert.match(result.out, /calc-v2: profile M runs without a standby since a failover: rebuild one/);
  assert.doesNotMatch(result.out, /the app does not answer/);
}));

test("smoke.sh and watch.sh never use compose.yml alone", () => {
  for (const file of ["deploy/smoke.sh", "deploy/watch.sh"]) {
    const script = code(file);
    assert.match(script, /mapfile -t cfiles < <\(compose_files "?\$?\S*"? "\$\{?(profile|DB_PROFILE:-s)\}?"\)/, file);
    assert.doesNotMatch(script, /-f "?[^ ]*compose\.yml/, file);
  }
});

test("pdfprep is built on the host, started with clamd before the worker, and its address is in a new installation", () => scratch((dir) => {
  const compose = read("deploy/compose.yml");
  assert.match(compose, /  pdfprep:\n    build: \.\/pdfprep\n    image: calc-v2-pdfprep:1\n/);
  const deploy = code("deploy/deploy.sh");
  assert.match(deploy, /^compose build -q$/m, "every image of deploy/ is built, pdfprep with db and edge");
  const started = deploy.indexOf("compose up -d clamd pdfprep");
  assert.ok(started !== -1 && started < deploy.indexOf("up -d --wait --wait-timeout 90 worker"));
  execFileSync("bash", [path.join(here, "init-env.sh"), path.join(dir, "etc"), "https://calc.example.internal"], { encoding: "utf8" });
  const app = readFileSync(path.join(dir, "etc", "app.env"), "utf8");
  assert.match(app, /^PDFPREP_ADDRESS=pdfprep:8080$/m);
  assert.match(app, /^LLM_DRIVER=off$/m);
}));
