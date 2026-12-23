import { canCalculate } from "./access";
// WEB-05 quoting: view parts the container-like quoting types share: the shell's grid of the
// children and the buttons that add a child through `ctx.addChild` (doc 13 §5 "own UI adds
// children"). A refused add is shown as the shell's notice with the refusal's reason.
import type { ReactNode } from "react";
import { type FullContext, isRefusal } from "@chlorofil-os/core";
import { useShellMount } from "@chlorofil-os/react";

export const BUTTON_CLASS =
  "min-h-12 rounded-md border border-input bg-background px-4 text-sm text-foreground disabled:opacity-60";
export const PRIMARY_BUTTON_CLASS =
  "min-h-12 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60";

export function ChildGrid({ ctx }: { ctx: FullContext<unknown> }) {
  const ref = useShellMount(ctx.mountChildGrid);
  return <div ref={ref} className="min-h-0" />;
}

/** A button that adds a child of `type` (with `data`) and opens it when `open` is set. */
export function AddChild({
  ctx,
  type,
  data,
  open,
  primary,
  children,
}: {
  ctx: FullContext<unknown>;
  type: string;
  data?: unknown;
  open?: boolean;
  primary?: boolean;
  children: ReactNode;
}) {
  if ((type === "quote" || type === "comparison") && !canCalculate()) return null;
  return (
    <button
      type="button"
      className={primary === true ? PRIMARY_BUTTON_CLASS : BUTTON_CLASS}
      disabled={ctx.readOnly}
      onClick={() => {
        const created = ctx.addChild(type, data);
        if (isRefusal(created)) {
          ctx.notify({ level: "error", text: created.reason });
          return;
        }
        if (open === true) ctx.navigate(created);
      }}
    >
      {children}
    </button>
  );
}
