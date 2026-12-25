// OPS-12 SBOM (doc 20 §9 supply chain): `node deploy/sbom.mjs [package-lock.json]` prints a CycloneDX 1.5 document of
// the npm packages a release runs and bundles: every package of the lockfile that is not a development-only one.
// It reads the lockfile alone, with nothing installed and no dependency of its own. `npm sbom` is not used: it refuses a
// tree whose lockfile disagrees with a workspace's declared development dependencies (doc 11 OQ-90).
// Not covered: the packages of the base image and the worker's Chromium (an image scanner's job, OQ-90).
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** The package URL of an npm package: a scope's `@` is written `%40`. */
export function purlOf(name, version) {
  return `pkg:npm/${name.startsWith("@") ? `%40${name.slice(1)}` : name}@${version}`;
}

/** The SHA-512 of an `integrity` string as CycloneDX writes it (hex), when the lockfile has one. */
function hashesOf(integrity) {
  const sha512 = (integrity ?? "").split(" ").find((entry) => entry.startsWith("sha512-"));
  return sha512 === undefined ? [] : [{ alg: "SHA-512", content: Buffer.from(sha512.slice("sha512-".length), "base64").toString("hex") }];
}

/** The CycloneDX document of a parsed lockfile (lockfileVersion 2 or 3). */
export function sbomOf(lock) {
  if (lock.packages === undefined) throw new Error("sbom: a lockfile of version 2 or later is needed");
  const seen = new Map();
  for (const [key, entry] of Object.entries(lock.packages)) {
    // The root, the workspace folders and the links to them are this repository's own code, not packages.
    if (!key.includes("node_modules/") || entry.link === true || entry.dev === true) continue;
    const name = entry.name ?? key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
    if (entry.version === undefined) continue;
    const purl = purlOf(name, entry.version);
    if (seen.has(purl)) continue;
    seen.set(purl, {
      type: "library",
      "bom-ref": purl,
      name,
      version: entry.version,
      purl,
      ...(entry.license === undefined ? {} : { licenses: [{ expression: String(entry.license) }] }),
      ...(hashesOf(entry.integrity).length === 0 ? {} : { hashes: hashesOf(entry.integrity) }),
      scope: entry.optional === true || entry.devOptional === true ? "optional" : "required",
    });
  }
  const components = [...seen.values()].sort((a, b) => (a.purl < b.purl ? -1 : a.purl > b.purl ? 1 : 0));
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    version: 1,
    metadata: { component: { type: "application", name: lock.name ?? "app", version: lock.version ?? "0.0.0" } },
    components,
  };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lock = JSON.parse(readFileSync(process.argv[2] ?? "package-lock.json", "utf8"));
  process.stdout.write(`${JSON.stringify(sbomOf(lock), null, 2)}\n`);
}
