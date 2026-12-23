// OPS-02 check: the ESLint rules behind the unit boundaries of specs/14 §1 and §2 (rules 1, 3, 4).
//
//   calc-boundaries/unit-imports  package rules, layer rules, and "another unit only through its index.ts"
//   calc-boundaries/no-cycle      any import cycle between files, and any cycle between units
//
// The rules hold no knowledge of this repository: packages, unit folders and layers are data, given
// in `settings.calcBoundaries` by eslint.config.js. Paths in that data are relative to the folder
// ESLint runs in (the repository root; a fixture tree in lint/boundaries.test.mjs).
//
// CommonJS because the root package.json declares no module type and the LLD names `eslint.config.js`.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

/** Files that take part in the import graph: the ones `npm run lint` covers. */
const SOURCE_FILE = /\.tsx?$/;
/** The public interface of a unit. */
const INDEX_FILE = /^index\.tsx?$/;
/** TypeScript sources an emitted-file extension in a specifier stands for (`./money.js` is `money.ts`). */
const SOURCES_OF = { ".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] };

function toPosix(file) {
  return file.split(path.sep).join("/");
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** The layout data of eslint.config.js; a missing block is a configuration error, not "no findings". */
function layoutOf(context) {
  const layout = context.settings.calcBoundaries;
  if (layout === undefined) throw new Error("calc-boundaries: settings.calcBoundaries is not set (see eslint.config.js)");
  return layout;
}

/** The file a path without a settled extension names, or undefined when nothing is there. */
function resolveFile(base) {
  const extension = path.extname(base);
  const stem = base.slice(0, base.length - extension.length);
  const candidates = [
    ...(SOURCES_OF[extension] ?? []).map((source) => stem + source),
    base,
    ...[".ts", ".tsx", ".d.ts", ".js", ".mjs"].map((added) => base + added),
    ...["index.ts", "index.tsx", "index.js"].map((index) => path.join(base, index)),
  ];
  return candidates.find(isFile);
}

/**
 * The absolute path an import specifier points to, or undefined for anything outside the repository's
 * own code (npm packages, `node:` built-ins, the `@/` alias of the framework checkout).
 * A relative specifier is resolved from the importing file; a workspace package name resolves to the
 * package's entry file, a path under the name to that path inside the package folder.
 * A target that does not exist is still returned (as the path asked for): where it points is enough
 * to judge a boundary.
 */
function resolveImport(root, layout, fromFile, specifier) {
  const clean = specifier.split("?")[0];
  let base;
  if (clean.startsWith(".")) {
    base = path.resolve(path.dirname(fromFile), clean);
  } else {
    const pkg = layout.packages.find((candidate) => clean === candidate.name || clean.startsWith(`${candidate.name}/`));
    if (pkg === undefined) return undefined;
    base = clean === pkg.name ? path.join(root, pkg.dir, pkg.entry ?? "") : path.join(root, pkg.dir, clean.slice(pkg.name.length + 1));
  }
  return resolveFile(base) ?? base;
}

/**
 * Where a file sits in the layout, or undefined when it is outside the repository or in node_modules.
 *   rel      path from the root, with forward slashes
 *   pkg      folder of the package it belongs to
 *   isEntry  it is that package's entry file
 *   unit     id of its unit (`<group>:<name>`); one unit may span several folders of a group
 *   isIndex  it is the index.ts of its unit folder
 *   layered  it is under the layered source root; `module` is its first folder there
 *            (no module: a file of the composition root)
 */
function locate(root, layout, file) {
  const rel = toPosix(path.relative(root, file));
  if (rel === "" || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel) || rel.split("/").includes("node_modules")) return undefined;
  const under = (dir) => rel.startsWith(`${dir}/`);
  const place = { rel };

  const pkg = layout.packages.find((candidate) => rel === candidate.dir || under(candidate.dir));
  if (pkg !== undefined) {
    place.pkg = pkg.dir;
    place.isEntry = pkg.entry !== undefined && rel === `${pkg.dir}/${pkg.entry}`;
  }

  for (const unitRoot of layout.units) {
    if (!under(unitRoot.root)) continue;
    const parts = rel.slice(unitRoot.root.length + 1).split("/");
    if (parts.length <= unitRoot.depth) continue;
    place.unit = `${unitRoot.group}:${parts.slice(0, unitRoot.depth).join("/")}`;
    place.isIndex = parts.length === unitRoot.depth + 1 && INDEX_FILE.test(parts[unitRoot.depth]);
    break;
  }

  if (under(layout.layers.root)) {
    place.layered = true;
    const parts = rel.slice(layout.layers.root.length + 1).split("/");
    if (parts.length > 1) place.module = parts[0];
  }
  return place;
}

/** Every source file of a unit: the unit's folder under each root of its group. */
function unitFiles(root, layout, unit) {
  const separator = unit.indexOf(":");
  const group = unit.slice(0, separator);
  const name = unit.slice(separator + 1);
  const files = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(full);
      } else if (SOURCE_FILE.test(entry.name) && locate(root, layout, full)?.unit === unit) {
        files.push(full);
      }
    }
  };
  for (const unitRoot of layout.units) {
    if (unitRoot.group === group) walk(path.join(root, unitRoot.root, name));
  }
  return files;
}

/** Parsed imports per file, reused while the file is unchanged (an editor keeps this process alive). */
const parsedImports = new Map();

/**
 * The repository files a source file imports, read from disk. Type-only imports, import types
 * (`import("./x.js").T`), re-exports and `import()` count: each is a dependency on the other file.
 * (confirm: specs/14 §2 rule 4 does not say whether a type-only import closes a cycle; it does here.)
 */
function importsOf(root, layout, file) {
  if (!SOURCE_FILE.test(file)) return [];
  let modified;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return [];
    modified = stat.mtimeMs;
  } catch {
    return [];
  }
  const key = `${root}\0${file}`;
  const known = parsedImports.get(key);
  if (known !== undefined && known.modified === modified) return known.targets;

  const targets = [];
  for (const imported of ts.preProcessFile(fs.readFileSync(file, "utf8"), true, true).importedFiles) {
    const target = resolveImport(root, layout, file, imported.fileName);
    if (target !== undefined && locate(root, layout, target) !== undefined && !targets.includes(target)) targets.push(target);
  }
  parsedImports.set(key, { modified, targets });
  return targets;
}

/** Shortest path from `start` to `goal` along `next`, both ends included; undefined when there is none. */
function findPath(start, goal, next) {
  const cameFrom = new Map([[start, undefined]]);
  const queue = [start];
  for (let at = 0; at < queue.length; at += 1) {
    const node = queue[at];
    if (node === goal) {
      const steps = [];
      for (let step = node; step !== undefined; step = cameFrom.get(step)) steps.unshift(step);
      return steps;
    }
    for (const following of next(node)) {
      if (!cameFrom.has(following)) {
        cameFrom.set(following, node);
        queue.push(following);
      }
    }
  }
  return undefined;
}

/**
 * Visitors that call `check(node, specifier)` for every static module specifier of the linted file:
 * import and export declarations, `import()`, `import x = require()` and import types. They cover what
 * `importsOf` reads from disk, so an edge of the graph is also an import some file is judged on.
 */
function importVisitors(check) {
  const visit = (node) => {
    if (node.source != null && typeof node.source.value === "string") check(node.source, node.source.value);
  };
  return {
    ImportDeclaration: visit,
    ExportNamedDeclaration: visit,
    ExportAllDeclaration: visit,
    ImportExpression: visit,
    TSExternalModuleReference(node) {
      if (typeof node.expression.value === "string") check(node.expression, node.expression.value);
    },
    // An import type, `import("./x.js").T` or `typeof import("./x.js")` where a type is expected. The
    // parser gives the specifier as `source` in its newer versions and as `argument.literal` before.
    TSImportType(node) {
      const literal = node.source ?? node.argument?.literal;
      if (literal != null && typeof literal.value === "string") check(literal, literal.value);
    },
  };
}

/** Package rules (specs/14 §1), layer rules (§2 rules 1 and 3) and the index.ts rule (§2 rule 1). */
const unitImports = {
  meta: {
    type: "problem",
    docs: { description: "A unit imports only what specs/14 §1 and §2 allow, and another unit only through its index.ts." },
    schema: [],
    messages: {
      packageImport: "'{{from}}' may not import '{{to}}': {{pkg}} may import from the repository only {{allowed}} (specs/14 §1).",
      deepPackage: "Import {{pkg}} by its package name, not '{{to}}' inside it (specs/14 §2 rule 1).",
      layer: "Module '{{from}}' may not import module '{{to}}': only its own module, a lower layer or an edge of the graph (specs/14 §2 rules 1 and 3).",
      unknownModule: "'{{module}}' is not a module in the layer table of eslint.config.js (specs/14 §2).",
      compositionRoot: "A unit may not import the composition root '{{to}}'; calls go down the graph (specs/14 §2 rules 3 and 7).",
      deepUnit: "Deep import of '{{to}}': import unit '{{unit}}' through its index.ts (specs/14 §2 rule 1).",
    },
  },
  create(context) {
    const root = context.cwd;
    const layout = layoutOf(context);
    const from = locate(root, layout, context.filename);
    if (from === undefined || from.pkg === undefined) return {};

    const layerOf = (module) => layout.layers.order.findIndex((layer) => layer.includes(module));

    return importVisitors((node, specifier) => {
      const target = resolveImport(root, layout, context.filename, specifier);
      const to = target === undefined ? undefined : locate(root, layout, target);
      if (to === undefined) return;

      if (to.pkg !== from.pkg) {
        const allowed = layout.packages.find((pkg) => pkg.dir === from.pkg).mayImport;
        if (to.pkg === undefined || !allowed.includes(to.pkg)) {
          const list = allowed.length === 0 ? "nothing" : allowed.join(", ");
          context.report({ node, messageId: "packageImport", data: { from: from.rel, to: to.rel, pkg: from.pkg, allowed: list } });
        } else if (!to.isEntry) {
          context.report({ node, messageId: "deepPackage", data: { pkg: to.pkg, to: to.rel } });
        }
        return;
      }

      if (from.layered && to.layered && from.module !== undefined && from.module !== to.module) {
        if (to.module === undefined) {
          context.report({ node, messageId: "compositionRoot", data: { to: to.rel } });
          return;
        }
        const fromLayer = layerOf(from.module);
        const toLayer = layerOf(to.module);
        const unknown = fromLayer === -1 ? from.module : toLayer === -1 ? to.module : undefined;
        if (unknown !== undefined) {
          context.report({ node, messageId: "unknownModule", data: { module: unknown } });
          return;
        }
        const isEdge = (layout.layers.edges[from.module] ?? []).includes(to.module);
        if (toLayer >= fromLayer && !isEdge) {
          context.report({ node, messageId: "layer", data: { from: from.module, to: to.module } });
          return;
        }
      }

      if (to.unit !== undefined && to.unit !== from.unit && !to.isIndex) {
        context.report({ node, messageId: "deepUnit", data: { to: to.rel, unit: to.unit } });
      }
    });
  },
};

/**
 * Cycles (specs/14 §2 rule 4; specs/19 OPS-02 behaviour 2: "any import cycle fails the check").
 * Two graphs: files, and units (a file outside every unit is its own node there). The second finds two
 * units that depend on each other through different files, which no file-level cycle shows.
 * Each import that starts a cycle is reported in the file that holds it.
 */
const noCycle = {
  meta: {
    type: "problem",
    docs: { description: "No import cycle between files and none between units." },
    schema: [],
    messages: {
      fileCycle: "Import cycle: {{cycle}} (specs/14 §2 rule 4).",
      unitCycle: "Cycle between units: {{cycle}} (specs/14 §2 rule 4).",
    },
  },
  create(context) {
    const root = context.cwd;
    const layout = layoutOf(context);
    const file = context.filename;
    if (locate(root, layout, file) === undefined) return {};

    const UNIT = "unit ";
    const nodeOf = (target) => {
      const unit = locate(root, layout, target)?.unit;
      return unit === undefined ? target : UNIT + unit;
    };
    const label = (node) => (node.startsWith(UNIT) ? node.slice(UNIT.length) : toPosix(path.relative(root, node)));

    const nextFiles = (from) => importsOf(root, layout, from);
    const nextNodesMemo = new Map();
    const nextNodes = (node) => {
      let following = nextNodesMemo.get(node);
      if (following === undefined) {
        const files = node.startsWith(UNIT) ? unitFiles(root, layout, node.slice(UNIT.length)) : [node];
        following = [...new Set(files.flatMap(nextFiles).map(nodeOf))].filter((other) => other !== node);
        nextNodesMemo.set(node, following);
      }
      return following;
    };

    return importVisitors((node, specifier) => {
      const target = resolveImport(root, layout, file, specifier);
      if (target === undefined || locate(root, layout, target) === undefined) return;

      const files = findPath(target, file, nextFiles);
      if (files !== undefined) {
        context.report({ node, messageId: "fileCycle", data: { cycle: [file, ...files].map(label).join(" -> ") } });
        return;
      }
      const here = nodeOf(file);
      const there = nodeOf(target);
      if (here === there) return;
      const nodes = findPath(there, here, nextNodes);
      if (nodes !== undefined) {
        context.report({ node, messageId: "unitCycle", data: { cycle: [here, ...nodes].map(label).join(" -> ") } });
      }
    });
  },
};

module.exports = {
  meta: { name: "calc-boundaries" },
  rules: { "unit-imports": unitImports, "no-cycle": noCycle },
};
