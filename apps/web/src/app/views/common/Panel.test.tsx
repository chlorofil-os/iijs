// @vitest-environment jsdom
// The first-party views' `Panel` (CONTRIBUTING.md: everything after sign-in is a card; forms open
// inside their card, and `Modal` is for the step-up prompt alone): the form is part of its card, not
// an overlay above the shell; it is named by its title; focus moves into it and back to where it was;
// Escape inside it closes it and goes no further, Escape elsewhere is not its business.
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Panel } from "./ui";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom lays nothing out and has no scrollIntoView.
const scrolled = vi.fn();
Element.prototype.scrollIntoView = scrolled;

let root: Root | undefined;
let host: HTMLElement = document.body;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  root = undefined;
  scrolled.mockClear();
});

/** A card with the button that asked for the form and, while `open`, the form. */
function show(open: boolean, onClose: () => void): void {
  act(() =>
    root?.render(
      <div data-card="">
        <button type="button">Add</button>
        {open ? (
          <Panel title="Add a rule" onClose={onClose}>
            <input aria-label="Name" />
          </Panel>
        ) : null}
      </div>,
    ),
  );
}

function element<T extends Element>(selector: string): T {
  const found = host.querySelector<T>(selector);
  if (found === null) throw new Error(`no ${selector}`);
  return found;
}

const key = (target: Element, name: string) => act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })));

describe("Panel", () => {
  it("opens in place inside its card, named by its title, and moves focus into it and back", () => {
    const onClose = vi.fn();
    show(false, onClose);
    const add = element<HTMLButtonElement>("button");
    add.focus();
    show(true, onClose);

    const panel = element<HTMLElement>("[data-card] > section");
    expect(document.querySelector('[role="dialog"], [aria-modal]')).toBeNull();
    expect(document.getElementById(panel.getAttribute("aria-labelledby") ?? "")?.textContent).toBe("Add a rule");
    expect(document.activeElement).toBe(element("input"));
    expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });

    show(false, onClose);
    expect(host.querySelector("section")).toBeNull();
    expect(document.activeElement).toBe(add);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on Escape inside it, and the key goes no further; Escape elsewhere leaves it open", () => {
    const onClose = vi.fn();
    const keys: string[] = [];
    const outside = (event: KeyboardEvent) => void keys.push(event.key);
    window.addEventListener("keydown", outside);
    try {
      show(true, onClose);
      key(element("input"), "Enter");
      expect(onClose).not.toHaveBeenCalled();
      key(element("input"), "Escape");
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(keys).toEqual(["Enter"]);
      key(element("button"), "Escape");
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(keys).toEqual(["Enter", "Escape"]);
    } finally {
      window.removeEventListener("keydown", outside);
    }
  });
});
