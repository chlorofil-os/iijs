// CC-13 vectors: the Vitest run of calc-core, with the line-coverage gate of NFR-7 (specs/15 "## CC-13" Tests:
// "coverage target for `calc-core` is >= 80% lines"; specs/01 NFR-7, specs/08 "Maintainability").
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      // Every engine file counts, loaded by a test or not; the tests themselves are not measured.
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts"],
      // (confirm) The specs name the target only; a text summary on the console is the smallest report.
      reporter: ["text-summary"],
      // (confirm) NFR-7 sets the line target only; no gate on statements, branches or functions is added.
      thresholds: { lines: 80 },
    },
  },
});
