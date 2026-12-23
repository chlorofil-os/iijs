// CC-09 pipeline: STEP_ORDER, buildPipeline and runPipeline (specs/15 "## CC-09" behaviour 1, 2; Tests:
// "pipeline assembly per class matches the capability").
import { describe, expect, it } from "vitest";
import { allCapabilities, getCapability } from "../capability/index.js";
import type { Capability, StepCode } from "../capability/index.js";
import { STEP_ORDER, buildPipeline, runPipeline } from "./index.js";
import type { Context, Step } from "./index.js";
import { contextOf, request } from "./test-fixture.js";

const withSteps = (steps: StepCode[]): Capability => ({ ...getCapability("private-car"), steps });

describe("STEP_ORDER", () => {
  it("is the 18 step codes of the step table, in order", () => {
    expect(STEP_ORDER).toEqual([
      "od_rate",
      "tp_rate",
      "voluntary_deductible",
      "bus_passenger_load",
      "miscd_imt46_47",
      "cng_kit",
      "accessories",
      "gvw_surcharge",
      "imt23",
      "ncb",
      "commercial_discount",
      "addons",
      "miscd_imt34_44",
      "tp_items",
      "net_before_loading",
      "loading",
      "gst",
      "final",
    ]);
  });
});

describe("buildPipeline", () => {
  for (const capability of allCapabilities()) {
    it(`${capability.cls}: one step module per capability step, in STEP_ORDER`, () => {
      const steps = buildPipeline(capability);
      expect(steps.map((s) => s.code)).toEqual(capability.steps);
      const positions = steps.map((s) => STEP_ORDER.indexOf(s.code));
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);
      for (const step of steps) {
        expect(typeof step.applies).toBe("function");
        expect(typeof step.run).toBe("function");
      }
    });
  }

  it("returns the steps in STEP_ORDER whatever the order the capability lists them in", () => {
    const listed: StepCode[] = ["final", "gst", "net_before_loading", "tp_items", "ncb", "tp_rate", "od_rate"];
    expect(buildPipeline(withSteps(listed)).map((s) => s.code)).toEqual([
      "od_rate",
      "tp_rate",
      "ncb",
      "tp_items",
      "net_before_loading",
      "gst",
      "final",
    ]);
  });

  it("refuses an unknown step code at start-up", () => {
    const steps = [...getCapability("private-car").steps, "surcharge" as StepCode];
    expect(() => buildPipeline(withSteps(steps))).toThrow(/unknown step/);
  });

  it("refuses a step missing its prerequisite: ncb without od_rate", () => {
    const steps: StepCode[] = ["tp_rate", "ncb", "tp_items", "net_before_loading", "gst", "final"];
    expect(() => buildPipeline(withSteps(steps))).toThrow(/ncb needs od_rate/);
  });

  it("refuses tp_items without tp_rate", () => {
    const steps: StepCode[] = ["od_rate", "ncb", "tp_items", "net_before_loading", "gst", "final"];
    expect(() => buildPipeline(withSteps(steps))).toThrow(/tp_items needs tp_rate/);
  });

  it("refuses a repeated step", () => {
    const steps: StepCode[] = [...getCapability("private-car").steps, "ncb"];
    expect(() => buildPipeline(withSteps(steps))).toThrow(/repeated/);
  });
});

describe("runPipeline", () => {
  it("calls applies then run for each step in order, and run only when the step applies", () => {
    const calls: string[] = [];
    const fake = (code: StepCode, applies: boolean): Step => ({
      code,
      applies: (c: Context) => {
        calls.push(`applies ${code}`);
        expect(c).toBe(context);
        return applies;
      },
      run: () => {
        calls.push(`run ${code}`);
      },
    });
    const context = contextOf(request("private-car", "comprehensive", { vehicle_age: 1 }));
    runPipeline([fake("od_rate", true), fake("tp_rate", false), fake("gst", true)], context);
    expect(calls).toEqual(["applies od_rate", "run od_rate", "applies tp_rate", "applies gst", "run gst"]);
  });
});
