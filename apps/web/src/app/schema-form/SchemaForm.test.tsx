// @vitest-environment jsdom
// WEB-04 schema-form tests (specs/19 "## WEB-04" Tests: "keyboard and screen-reader pass (WCAG 2.2
// AA)"; behaviour 6 and 8): the rendered form. Every control is a native, focusable form element
// with an accessible name; errors are tied to their control; controls that do not apply are not
// rendered; a "required" hint shows only after the control is left or on save.
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { answered, CLASSES, COMPREHENSIVE_CHAIN, LIABILITY_CHAIN, LISTS, schemaOf } from "./fixtures";
import { type FieldErrors, SchemaForm } from "./index";
import type { FormValue } from "./value";
import type { VehicleClass } from "@calc-v2/calc-core";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

interface Props {
  readonly cls: VehicleClass;
  readonly value: FormValue;
  readonly errors?: FieldErrors;
  readonly submitted?: boolean;
  readonly onChange?: (next: FormValue) => void;
}

function render({ cls, value, errors, submitted, onChange }: Props): HTMLElement {
  host = document.createElement("div");
  document.body.append(host);
  const r = createRoot(host);
  root = r;
  act(() => {
    r.render(
      <SchemaForm
        schema={schemaOf(cls)}
        lists={LISTS}
        value={value}
        onChange={(next) => onChange?.(next)}
        errors={errors}
        submitted={submitted}
      />,
    );
  });
  return host;
}

const CONTROLS = "input, select, textarea, button";

/** The accessible name of a control: aria-label, a label for its id, or the label around it. */
function accessibleName(el: Element, scope: HTMLElement): string {
  const aria = el.getAttribute("aria-label");
  if (aria !== null && aria.trim() !== "") return aria;
  const id = el.getAttribute("id");
  if (id !== null) {
    const byFor = scope.querySelector(`label[for="${id}"]`);
    if (byFor !== null && (byFor.textContent ?? "").trim() !== "") return byFor.textContent ?? "";
  }
  const around = el.closest("label");
  return (around?.textContent ?? "").trim();
}

describe("SchemaForm: keyboard and screen reader (WCAG 2.2 AA)", () => {
  const cases = CLASSES.flatMap((cls) => [
    [cls, "comprehensive", answered(cls, COMPREHENSIVE_CHAIN[cls])] as const,
    [cls, "liability_only", answered(cls, LIABILITY_CHAIN[cls])] as const,
  ]);

  it.each(cases)("%s %s: every control is native, named, reachable by keyboard and shows its focus", (cls, _variant, value) => {
    const el = render({ cls, value });
    const controls = [...el.querySelectorAll(CONTROLS)];
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) {
      expect(accessibleName(control, el), control.outerHTML).not.toBe("");
      const tabindex = control.getAttribute("tabindex");
      expect(tabindex === null || Number(tabindex) === 0, control.outerHTML).toBe(true);
      // Behaviour 6: controls that do not apply are not rendered, never disabled.
      expect(control.hasAttribute("disabled"), control.outerHTML).toBe(false);
    }
    // Focus visible (WCAG 2.2 AA 2.4.7). jsdom computes no styles, so this checks the classes that
    // draw the ring: on the control itself, or, for a visually hidden control (a radio drawn as a
    // segment), on the label box around it while the control inside has keyboard focus.
    for (const control of controls) {
      const own = control.getAttribute("class") ?? "";
      if (/(^|\s)sr-only(\s|$)/.test(own)) {
        const box = control.closest("label")?.getAttribute("class") ?? "";
        expect(box, control.outerHTML).toMatch(/(^|\s)(has-\[:focus-visible\]|focus-within):ring-2(\s|$)/);
      } else {
        expect(own, control.outerHTML).toMatch(/(^|\s)(focus|focus-visible):ring-2(\s|$)/);
      }
    }
    // Radios are grouped under a legend that names the group.
    for (const radio of el.querySelectorAll('input[type="radio"]')) {
      const legend = radio.closest("fieldset")?.querySelector("legend");
      expect((legend?.textContent ?? "").trim(), radio.outerHTML).not.toBe("");
    }
  });

  it("radios of one control share a name, so arrow keys move within the group", () => {
    const el = render({ cls: "private-car", value: answered("private-car", COMPREHENSIVE_CHAIN["private-car"].slice(0, 1)) });
    const groups = new Map<string, number>();
    for (const radio of el.querySelectorAll('input[type="radio"]')) {
      const name = radio.getAttribute("name") ?? "";
      expect(name).not.toBe("");
      groups.set(name, (groups.get(name) ?? 0) + 1);
    }
    // Policy variant (3 options) and zone (2 options).
    expect([...groups.values()].sort()).toEqual([2, 3]);
  });

  it("a server error is shown under its field and tied to the control", () => {
    const value = answered("private-car", COMPREHENSIVE_CHAIN["private-car"]);
    const el = render({ cls: "private-car", value, errors: { "inputs.insured_value": ["Enter the insured declared value"] } });
    const message = [...el.querySelectorAll("li")].find((li) => li.textContent === "Enter the insured declared value");
    expect(message).toBeDefined();
    const list = message?.closest("ul");
    const listId = list?.getAttribute("id") ?? "";
    expect(listId).not.toBe("");
    const control = el.querySelector(`[aria-describedby="${listId}"]`);
    expect(control).not.toBeNull();
    expect(control?.getAttribute("aria-invalid")).toBe("true");
    expect(list?.getAttribute("aria-live")).toBe("polite");
  });

  it("a server error on a nested field (an add-on amount) shows under its control", () => {
    const value = answered("private-car", [...COMPREHENSIVE_CHAIN["private-car"], ["inputs.addons.zero_dep.amount", "9"]]);
    const el = render({ cls: "private-car", value, errors: { "inputs.addons.zero_dep.amount": ["Too low"] } });
    expect(el.textContent).toContain("Too low");
  });
});

describe("SchemaForm: required hint (behaviour 8)", () => {
  const firstAnswered = answered("private-car", COMPREHENSIVE_CHAIN["private-car"].slice(0, 1));
  const REQUIRED = "Required";

  it("is not shown while the form is first filled", () => {
    const el = render({ cls: "private-car", value: firstAnswered });
    expect(el.textContent).not.toContain(REQUIRED);
  });

  it("is shown on save", () => {
    const el = render({ cls: "private-car", value: firstAnswered, submitted: true });
    expect(el.textContent).toContain(REQUIRED);
  });

  it("is shown after the control is left", () => {
    const el = render({ cls: "private-car", value: firstAnswered });
    // The radios of the policy variant come first (three), then those of the zone.
    const zoneRadio = el.querySelectorAll('input[type="radio"]')[3];
    expect(zoneRadio).toBeDefined();
    act(() => {
      zoneRadio?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(el.textContent).toContain(REQUIRED);
  });
});

describe("SchemaForm: changes go through resetDependents (behaviour 3)", () => {
  it("choosing another variant clears the later answers in the value passed to onChange", () => {
    const onChange = vi.fn<(next: FormValue) => void>();
    const el = render({ cls: "private-car", value: answered("private-car", COMPREHENSIVE_CHAIN["private-car"]), onChange });
    const radios = [...el.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    const liability = radios.find((r) => (r.closest("label")?.textContent ?? "").includes("Liability"));
    expect(liability).toBeDefined();
    act(() => liability?.click());
    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0]?.[0];
    expect(next?.policy_variant).toBe("liability_only");
    expect(next?.inputs).toEqual({});
  });
});

describe("SchemaForm: number display and age wording", () => {
  it("shows an amount grouped out of focus and as typed in focus", () => {
    const el = render({ cls: "private-car", value: answered("private-car", COMPREHENSIVE_CHAIN["private-car"]) });
    const idv = el.querySelector<HTMLInputElement>('input[id$="-inputs-insured_value"]');
    expect(idv?.value).toBe("5,50,000");
    act(() => idv?.focus());
    expect(idv?.value).toBe("550000");
    act(() => idv?.blur());
    expect(idv?.value).toBe("5,50,000");
  });

  it("says 1 year, not 1 years", () => {
    const el = render({ cls: "private-car", value: answered("private-car", COMPREHENSIVE_CHAIN["private-car"]) });
    const age = el.querySelector<HTMLSelectElement>('select[id$="-inputs-vehicle_age"]');
    const label = (code: string) => [...(age?.options ?? [])].find((option) => option.value === code)?.textContent;
    expect(label("1")).toBe("1 year");
    expect(label("2")).toBe("2 years");
  });
});
