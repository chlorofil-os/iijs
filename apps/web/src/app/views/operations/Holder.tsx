/** WEB-08: the full view of `board` and `desk`: the cards in them. */
import type { FullContext } from "@chlorofil-os/core";
import { fromReact, useShellMount } from "@chlorofil-os/react";

function Holder({ ctx }: { ctx: FullContext }) {
  const grid = useShellMount(ctx.mountChildGrid);
  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <p className="text-sm text-muted-foreground">{ctx.summary.text}</p>
      <div ref={grid} className="min-h-0 flex-1" />
    </div>
  );
}
export default fromReact(Holder);
