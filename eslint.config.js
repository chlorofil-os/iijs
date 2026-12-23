// OPS-02 check: lint config (specs/19 "## OPS-02"). It carries the boundary and cycle rules of
// specs/14 §1 (package rules 1 and 2) and §2 (layer rules 1, 3 and 4); nothing else is linted yet.
// The rules are lint/boundaries.cjs; this file is the layout they check, as data. A new package or
// backend module is added here when its first unit is built.
//
// CommonJS: the root package.json declares no module type.
"use strict";

const parser = require("@typescript-eslint/parser");
const boundaries = require("./lint/boundaries.cjs");

/** The two packages `apps/web` and `apps/api` share (specs/14 §1 rule 2). */
const SHARED = ["packages/calc-core", "packages/domain-types"];

const layout = {
  // Workspace packages: `entry` is the file a bare import of `name` gives (the package's public
  // surface); `mayImport` lists the repository folders it may import from, besides itself.
  packages: [
    // specs/14 §1 rule 1: calc-core imports nothing from the repo.
    { name: "@calc-v2/calc-core", dir: "packages/calc-core", entry: "src/index.ts", mayImport: [] },
    // Generated from the contract (DT-01); it has no import from the repo.
    { name: "@calc-v2/domain-types", dir: "packages/domain-types", entry: "src/index.ts", mayImport: [] },
    // specs/14 §1 rule 2: the apps never import each other, so neither has an entry.
    { name: "@calc-v2/api", dir: "apps/api", mayImport: SHARED },
    { name: "@calc-v2/web", dir: "apps/web", mayImport: SHARED },
  ],

  // Where units live: a unit is the folder `depth` levels under `root`, and its public interface is
  // the index.ts of that folder. Units of one `group` with the same name are one unit (a card type of
  // apps/web has its files in app/types/<unit> and app/views/<unit>, specs/14 §7 "Source layout").
  // The first root that holds a file decides, so the narrower roots come first.
  units: [
    { group: "calc-core", root: "packages/calc-core/src", depth: 1 },
    { group: "api", root: "apps/api/src", depth: 2 },
    { group: "web", root: "apps/web/src/app/types", depth: 1 },
    { group: "web", root: "apps/web/src/app/views", depth: 1 },
    { group: "web", root: "apps/web/src/app", depth: 1 },
  ],

  // Layers inside apps/api (specs/14 §2), lowest first; a module is the first folder under `root`.
  // A module imports its own units and any module of a lower layer; inside one layer only along
  // `edges` (the arrows of the §2 graph). Files directly under `root` are the composition root
  // (AP-00), which may import every module and is imported by none.
  layers: {
    root: "apps/api/src",
    order: [
      // `db` is apps/api/src/db: the generated database types, owned by AP-02 (specs/16).
      // (confirm: specs/14 §2 does not place this folder; it is put in the platform layer here.)
      ["platform", "db"],
      ["iam"],
      ["catalog", "tariff", "quotes", "partners", "policies", "commission", "workspace"],
      // (confirm: the §2 graph draws RPT -> QUO, POL, COM, PRT only; rule 1 allows any lower layer,
      // which is what applies here.)
      ["reporting"],
      ["wiring"], // AP-00 adapters compose all lower layers.
    ],
    edges: {
      platform: ["db"],
      tariff: ["catalog"],
      quotes: ["tariff", "catalog"],
      policies: ["partners", "catalog", "quotes"],
      commission: ["policies", "partners", "catalog"],
    },
  },
};

module.exports = [
  // Only TypeScript sources under a package's src are linted: scripts and tool configs carry no unit.
  { ignores: ["**/node_modules/**", "**/dist/**", "lint/fixtures/**", "**/*.{js,cjs,mjs}"] },
  {
    files: ["apps/*/src/**/*.{ts,tsx}", "packages/*/src/**/*.{ts,tsx}"],
    languageOptions: { parser, sourceType: "module" },
    plugins: { "calc-boundaries": boundaries },
    settings: { calcBoundaries: layout },
    rules: {
      "calc-boundaries/unit-imports": "error",
      "calc-boundaries/no-cycle": "error",
    },
  },
];
