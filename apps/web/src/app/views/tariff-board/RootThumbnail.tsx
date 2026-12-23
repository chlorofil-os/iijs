// WEB-09 tariff-board: the thumbnail of `tariff-root`: its summary and the shell's child icons.
import type { ThumbnailContext } from "@chlorofil-os/core";
import { fromReact, useShellMount } from "@chlorofil-os/react";
import { SummaryThumbnail } from "../common";

function RootThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  const icons = useShellMount(ctx.mountChildIcons);
  return (
    <div className="flex h-full flex-col">
      <SummaryThumbnail ctx={ctx} />
      <div ref={icons} className="min-h-0 flex-1" />
    </div>
  );
}

export default fromReact(RootThumbnail);
